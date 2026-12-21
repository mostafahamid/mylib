// Keep metadata only when a source identifies it as a synopsis or a trailer.
function extractMedia(html) {
  const result = {};
  const clean = text => text.replace(/<[^>]+>/g," ").replace(/&nbsp;/g," ").replace(/&amp;/g,"&")
    .replace(/\s+/g," ").trim();
  const story = text => {
    const s = clean(text || "").replace(/^(?:خلاصه[‌ ]*داستان|درباره فیلم|داستان فیلم)\s*[:：]?\s*/,"");
    if (!result.summary && s.length >= 45 && s.length <= 5000 &&
        (s.match(/[آ-ی]/g) || []).length >= 25 && !/دانلود|لینک مستقیم|خرید اشتراک/.test(s)) result.summary = s;
  };
  const trailer = url => {
    if (!result.trailer && /^https:\/\/[^\s"'<>?#]+\.(?:mp4|webm|m4v)(?:\?[^\s"'<>]*)?$/i.test(url))
      result.trailer = url.replace(/&amp;/g,"&");
  };
  for (const m of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(m[1]);
      for (const item of [].concat(data["@graph"] || data)) {
        if (!["Movie","TVSeries","TVEpisode"].includes(item["@type"])) continue;
        story(item.description);
        trailer(item.trailer?.contentUrl);
      }
    } catch {}
  }
  for (const m of html.matchAll(/<p\b[^>]*>([\s\S]{1,5500}?)<\/p>/gi)) {
    if (/^خلاصه[‌ ]*داستان/.test(clean(m[1]))) story(m[1]);
  }
  for (const m of html.matchAll(/<(?:video|source|a)\b[^>]*?\b(?:href|src)=["'](https?:[^"']+)["']/gi)) {
    if (isTrailer(m[1])) trailer(m[1]);
  }
  return result;
}

function isTrailer(url) {
  return /(?:^|[./_ -])(?:trailer|teaser|tizer)(?=[./_ -]).*\.(?:mp4|webm|m4v)$/i.test(url.split(/[?#]/)[0].replace(/%20/g," "));
}
module.exports = {extractMedia,isTrailer};
