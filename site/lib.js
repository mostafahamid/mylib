// Shared helpers for index/app pages (app.js) and the mobile app UI (app-ui.js).
// One copy only: both pages load this file before their own script.
(() => {
  "use strict";
  const LIB = (window.LIB = window.LIB || {});
  const META = window.LIB_META || {};

  LIB.TYPES = META.types || ["فیلم", "سریال", "انیمه", "انیمیشن", "کالکشن", "سایر"];

  LIB.fa = (n, d) => Number(n).toLocaleString("fa-IR", d ? { minimumFractionDigits: d, maximumFractionDigits: d } : undefined);

  LIB.esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // Index rows carry separate English (15) and Persian (16) names.
  LIB.titleEn = (r) => (r && (r[15] || (r.length > 16 ? "" : r[0]))) || "";
  LIB.titleFa = (r) => (r && (r[16] || (r[15] ? "" : r[0]))) || "";
  LIB.titleSearch = (r) => [r[0], r[15], r[16], r[17]].filter(Boolean).join(" ");

  LIB.POSTER = "https://wsrv.nl/?url=image.tmdb.org/t/p/w342";
  LIB.POSTER_DIRECT = "https://image.tmdb.org/t/p/w342";
  LIB.BACKDROP = "https://wsrv.nl/?url=image.tmdb.org/t/p/w1280";
  LIB.BACKDROP_DIRECT = "https://image.tmdb.org/t/p/w1280";

  // A poster is either a TMDB path ("/abc.jpg") or a full URL from another
  // source (the source site's own cover), so full URLs are used as they are.
  const fullUrl = (p) => /^https?:\/\//i.test(String(p || ""));

  // tmdb blocks some networks, so the resize proxy comes first
  LIB.posterUrl = (p, w) =>
    !p ? "" : fullUrl(p) ? p : "https://wsrv.nl/?url=image.tmdb.org/t/p/w" + (w || 342) + p + "&w=" + (w || 342) + "&output=webp";
  LIB.posterDirect = (p, w) => (!p ? "" : fullUrl(p) ? p : "https://image.tmdb.org/t/p/w" + (w || 342) + p);

  // Signed-off sources only: never search for a different film by name.
  LIB.posterSources = (row, backdrop, width = 342) => {
    const urls = new Set();
    function add(path, w) {
      if (!path) return;
      if (/^\/[a-z0-9]+\.(jpg|png|webp)$/i.test(path)) {
        urls.add(LIB.posterUrl(path, w));
        urls.add(LIB.posterDirect(path, w));
      } else if (/^https:\/\//i.test(path)) {
        const src = path.replace(/&#0*38;|&amp;/g, "&");
        if (!/^https:\/\/[^/]+\.local\//i.test(src)) urls.add(src);
        const upload = src.match(/^https:\/\/www\.[\w-]+\.[a-z]+(\/wp-content\/uploads\/\d{4}\/\d{2}\/[^/?#]+)$/i);
        if (upload) urls.add("https://www.f2mland.top" + upload[1]);
      }
    }
    add(backdrop, width);
    const id = /^imdb:(tt\d{7,10})$/.exec(row[12] || "")?.[1];
    const byId = id && `https://images.metahub.space/poster/small/${id}/img`;
    if (byId && /^https:\/\/donyayeserial-new1\.top\//.test(row[7])) urls.add(byId);
    add(row[7], backdrop ? 500 : width);
    if (byId) urls.add(byId);
    return [...urls];
  };

  // Network-independent title art for the last resort, including offline mode.
  LIB.titleArt = (row) => {
    const title = LIB.titleFa(row) || LIB.titleEn(row) || row[0] || "مای‌لیپ";
    const seed = Array.from(row[12] || title).reduce((n,c) => (n*31 + c.codePointAt(0)) % 360, 0);
    const lines = [];
    for (const word of title.split(/\s+/)) {
      const last = lines.length - 1;
      if (last < 0 || lines[last].length + word.length > 16) lines.push(word);
      else lines[last] += " " + word;
    }
    if (lines.length > 4) lines[3] += "…";
    const text = lines.slice(0,4).map((line,i) =>
      `<text x="180" y="${270+i*43}" font-size="${Math.min(32,Math.floor(490/line.length))}" font-weight="bold">${LIB.esc(line)}</text>`).join("");
    const year = row[1] ? " · " + Number(row[1]).toLocaleString("fa-IR",{useGrouping:false}) : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 540" width="360" height="540">
      <defs><radialGradient id="light" cy=".2" r=".85"><stop stop-color="hsl(${seed},53%,40%)"/><stop offset="1" stop-color="#0d1222"/></radialGradient></defs>
      <rect width="360" height="540" fill="url(#light)"/>
      <g fill="none" stroke="white" stroke-opacity=".22"><circle cx="180" cy="136" r="73"/><circle cx="180" cy="136" r="62" stroke-dasharray="2 7"/></g>
      <path fill="white" opacity=".84" d="M163 105 211 136 163 167Z"/>
      <g fill="white" font-family="Tahoma,Arial,sans-serif" text-anchor="middle">${text}
      <text x="180" y="465" font-size="19" fill-opacity=".8">${LIB.esc((LIB.TYPES[row[2]] || "")+year)}</text></g></svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  };

  LIB.loadPoster = (img, row, backdrop, width) => {
    const sources = LIB.posterSources(row, backdrop, width);
    let timer;
    const stop = () => { clearTimeout(timer); img.onerror = img.onload = null; };
    function next() {
      clearTimeout(timer);
      if (!sources.length) {
        stop();
        img.dataset.titleArt = "true";
        img.src = LIB.titleArt(row);
        return;
      }
      img.src = sources.shift();
      timer = setTimeout(() => {
        // Native lazy loading may not have started for off-screen cards.
        if (img.loading === "lazy" && (!img.isConnected || img.getBoundingClientRect().top > innerHeight)) return;
        if (!img.naturalWidth) next();
      }, 8500);
    }
    img.onerror = next;
    img.onload = () => img.naturalWidth < 60 || img.naturalHeight < 80 ? next() : stop();
    next();
    return img;
  };

  LIB.norm = function (s) {
    return String(s)
      .toLowerCase()
      .replace(/[۰-۹٠-٩]/g, c => String(c.charCodeAt(0) & 15))
      .replace(/[يى]/g, "ی")
      .replace(/ك/g, "ک")
      .replace(/[أإآ]/g, "ا")
      .replace(/ؤ/g, "و")
      .replace(/ئ/g, "ی")
      .replace(/[‌\u200e\u200f\u064b-\u065f\u0670]/g, " ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  };

  // search text for one index row: title + persian title
  LIB.normRow = (row) => LIB.norm(row[0]) + (row[1] ? " " + row[1] : "");

  LIB.isPlayable = (value) => {
    try {
      const url = new URL(value);
      if (!["https:", "http:"].includes(url.protocol)) return false;
      if (/\.(mp4|mkv|webm|m4v|mov|ts|m3u8)$/i.test(url.pathname)) return true;
      // Some episode downloads use an ID as the filename and declare MP4 in the query.
      return /(^|\.)gapfilm\.ir$/i.test(url.hostname) &&
        /^\/download\//i.test(url.pathname) && url.searchParams.get("format")?.toLowerCase() === "mp4";
    } catch { return false; }
  };

  // Keep dubbed and subtitled versions apart. `rec.dub` holds the dubbed
  // links, so the arrays are compared by identity.
  LIB.splitPlay = function (links, dubLinks) {
    const dubSet = new Set(dubLinks || []);
    const p = links.filter((l) => LIB.isPlayable(l[0]));
    const isSub = (l) => l[2] === "soft" || l[2] === "hard";
    const isDub = (l) => dubSet.has(l) || !!l[3];
    return {
      dub: p.filter(isDub),
      sub: p.filter((l) => !isDub(l) && isSub(l)),
      other: p.filter((l) => !isDub(l) && !isSub(l)),
    };
  };

  LIB.SUB_LABEL = { soft: "softsub", hard: "hardsub", nosub: "بدون زیرنویس" };

  // Episode tuples contain URL, quality, subtitle type and dub flag.
  // Missing subtitle metadata does not establish that a file has no subtitles.
  LIB.episodeLabel = function (link, index = 0) {
    const type = link[3] ? "دوبله" :
      link[2] === "hard" ? "زیرنویس چسبیده" :
      link[2] === "soft" ? "زیرنویس فارسی" :
      link[2] === "nosub" ? "بدون زیرنویس" : "زیرنویس نامشخص";
    return (link[1] || "نسخهٔ " + LIB.fa(index + 1)) + " · " + type;
  };

  LIB.episodePicker = function (links, selected, onChange) {
    if (links.length === 1) {
      const label = document.createElement("span");
      label.className = "ep-version";
      label.textContent = LIB.episodeLabel(selected);
      return label;
    }
    const picker = document.createElement("select");
    picker.className = "ep-version";
    picker.setAttribute("aria-label", "انتخاب کیفیت و نسخه");
    links.forEach((link, i) => picker.add(new Option(LIB.episodeLabel(link, i), i)));
    picker.selectedIndex = links.indexOf(selected);
    picker.onchange = () => onChange(links[picker.selectedIndex]);
    return picker;
  };

  LIB.watchUrl = function (url, title, i, fromApp) {
    let h = "watch.html?u=" + encodeURIComponent(url) + "&title=" + encodeURIComponent(title || "");
    if (i != null && i !== "") h += "&i=" + encodeURIComponent(i);
    if (fromApp) h += "&from=app";
    return h;
  };

  // shards are plain scripts: shards-N.js calls window.LIB_SHARD
  const shards = (LIB.shards = {});
  window.LIB_SHARD = (n, data) => { shards[n] = data; };
  LIB.loadShard = function (n) {
    if (shards[n]) return Promise.resolve(shards[n]);
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "shards-" + n + ".js";
      s.onload = () => (shards[n] ? resolve(shards[n]) : reject(new Error("empty shard")));
      s.onerror = () => reject(new Error("shard " + n));
      document.head.appendChild(s);
    });
  };

  LIB.titleKey = i => {
    const row = window.LIB_INDEX[i];
    return row && (row[12] || [row[2], row[1], row[0]].join("/"));
  };
  // Store persistent identifiers alongside the numeric list used by older builds.
  let offsets;
  LIB.saveFavorites = items => {
    try {
      localStorage.setItem("lib_app_fav_ids", JSON.stringify(items.map(LIB.titleKey).filter(Boolean)));
      localStorage.setItem("lib_app_favs", JSON.stringify(items));
    } catch {}
  };
  LIB.favorites = () => {
    try {
      const ids = JSON.parse(localStorage.getItem("lib_app_fav_ids") || "null");
      if (Array.isArray(ids)) {
        if (!ids.length) return [];
        offsets ||= new Map(window.LIB_INDEX.map((_, i) => [LIB.titleKey(i), i]));
        return ids.map(id=>offsets.get(id)).filter(Number.isInteger);
      }
      const old = JSON.parse(localStorage.getItem("lib_app_favs") || "[]");
      const items = old.filter(i=>Number.isInteger(i) && LIB.titleKey(i));
      if (items.length) LIB.saveFavorites(items);
      return items;
    } catch {return [];}
  };
  LIB.seen = (i, season, episode, value) => {
    const key = ["seen", LIB.titleKey(i), season || 0, episode || 0].join(":");
    try {
      if (value === true) localStorage.setItem(key, "1");
      if (value === false) localStorage.removeItem(key);
      return localStorage.getItem(key) === "1";
    } catch { return false; }
  };

  // Watch history, shared by the site and the app UI. Newest first, max 24.
  LIB.HIST_KEY = "lib_watch_history";
  LIB.history = {
    read() {
      try {
        const list = JSON.parse(localStorage.getItem(LIB.HIST_KEY) || "[]");
        if (!Array.isArray(list)) return [];
        return list.filter(x => x && x.u).map(x => {
          if (x.id && x.id !== LIB.titleKey(x.i)) x.i = window.LIB_INDEX.findIndex((_,i) => LIB.titleKey(i) === x.id);
          return x;
        }).filter(x => x.i !== -1);
      } catch (_) { return []; }
    },
    save(entry) {
      if (!entry || !entry.u) return;
      const list = LIB.history.read().filter((x) => x.u !== entry.u);
      list.unshift(Object.assign({ ts: Date.now(), id: LIB.titleKey(entry.i) }, entry));
      try { localStorage.setItem(LIB.HIST_KEY, JSON.stringify(list.slice(0, 24))); } catch (_) {}
    },
    remove(url) {
      const list = LIB.history.read().filter((x) => x.u !== url);
      try { localStorage.setItem(LIB.HIST_KEY, JSON.stringify(list)); } catch (_) {}
    }
  };

  LIB.seenButton = (i,s,e) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "seen-toggle";
    function update(seen) {
      button.textContent = seen ? "✓ دیده‌ام" : "دیده‌ام";
      button.setAttribute("aria-pressed", String(seen));
    }
    update(LIB.seen(i,s,e));
    button.onclick = () => update(LIB.seen(i,s,e,!LIB.seen(i,s,e)));
    return button;
  };
  LIB.resumeUrl = entry => {
    const params = new URLSearchParams({ u:entry.u, title:entry.t, i:entry.i, at: Math.floor(entry.at) });
    if (entry.s) params.set("s",entry.s);
    if (entry.e) params.set("e",entry.e);
    return "watch.html?" + params;
  };
  LIB.copyText = function (text) {
    const legacy = () => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { return document.execCommand("copy"); }
      catch { return false; }
      finally { ta.remove(); }
    };
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true, legacy);
    }
    return Promise.resolve(legacy());
  };

  LIB.copyDownload = download => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-download";
    button.textContent = "کپی لینک";
    button.title = "کپی لینک دانلود نسخهٔ انتخابی";
    button.setAttribute("aria-live","polite");
    let timer;
    button.onclick = async () => {
      const url = download.getAttribute("href");
      if (!url) return;
      const copied = await LIB.copyText(url);
      if (!copied) {
        window.prompt("لینک دانلود را کپی کن",url);
        return;
      }
      clearTimeout(timer);
      button.textContent = "کپی شد";
      timer = setTimeout(() => { button.textContent = "کپی لینک"; },1500);
    };
    return button;
  };
})();
