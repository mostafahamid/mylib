// Local admin panel for the library.
// Start it:  node admin_server.js      (or double-click start_admin.cmd)
// Open:      http://127.0.0.1:8787
// It edits f2mland_links.json, can fetch new posts now, and can rebuild and
// publish the site (the site and the app read the same files).
// Login comes from admin_auth.json (created on first start, not in git).
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { fetchText, extractTitle, extractDownloads } = require("./f2mland_lib.js");

const ROOT = __dirname;
const PORT = Number(process.env.ADMIN_PORT || 8787);
const HOST = "127.0.0.1";
const DATA = path.join(ROOT, "f2mland_links.json");
const CACHE = path.join(ROOT, "tmdb_cache.json");
const AUTH_FILE = path.join(ROOT, "admin_auth.json");
const LOG = path.join(ROOT, "update.log");
const ZDATA = path.join(ROOT, "zardfilm_links.json");
const MANUAL = path.join(ROOT, "posters_manual.json");
const POSTERS = path.join(ROOT, "posters.json");
const IMG_DIR = path.join(ROOT, "site", "img");
const SITE_ORIGIN = "https://mylib-site.pages.dev";
const ANNOUNCEMENT_FILE = path.join(ROOT, "site", "announcement.json");
const PAGE_SIZE = 24;

// ---------- login ----------
function loadAuth() {
  try {
    const a = JSON.parse(fs.readFileSync(AUTH_FILE, "utf8"));
    if (a.user && a.pass) return a;
  } catch (_) {}
  const auth = { user: "admin", pass: crypto.randomBytes(18).toString("base64url") };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2), {mode:0o600});
  console.log("login file created:", AUTH_FILE, "user:", auth.user);
  return auth;
}
const AUTH = loadAuth();
const sessions = new Map(); // token -> expiry ms
const SESSION_MS = 12 * 60 * 60 * 1000;

function newSession() {
  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, Date.now() + SESSION_MS);
  return token;
}
function sessionOf(req) {
  const raw = req.headers.cookie || "";
  const m = raw.match(/adminsession=([a-f0-9]+)/);
  if (!m) return null;
  const exp = sessions.get(m[1]);
  if (!exp) return null;
  if (exp < Date.now()) {
    sessions.delete(m[1]);
    return null;
  }
  return m[1];
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------- data ----------
let dataCache = null;
let dataMtime = 0;
function loadData() {
  const st = fs.statSync(DATA);
  if (dataCache && st.mtimeMs === dataMtime) return dataCache;
  dataCache = JSON.parse(fs.readFileSync(DATA, "utf8"));
  dataMtime = st.mtimeMs;
  return dataCache;
}
let writeQueue = Promise.resolve();
function saveData(list) {
  const next = JSON.stringify(list, null, 2);
  writeQueue = writeQueue.then(() => {
    fs.writeFileSync(DATA + ".tmp", next);
    fs.renameSync(DATA + ".tmp", DATA);
  });
  return writeQueue;
}

// ---------- titles / posters ----------
const PERSIAN = /[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF\u200c]+/g;
const MARKETING = [/\s*بدون سانسور.*$/, /\s*با زیرنویس فارسی.*$/, /\s*زیرنویس فارسی.*$/, /\s*رایگان و کامل.*$/, /\s*کامل.*$/];
const PREFIX = /^(دانلود\s+)?(فیلم|سریال|انیمیشن|انیمه|دوبله|کالکشن|مراسم|استندآپ|استند)\s+/;

function unescapeHtml(s) {
  return String(s || "")
    .replace(/&#0*39;|&#8217;|&rsquo;/g, "'")
    .replace(/&#0*38;|&amp;/g, "&")
    .replace(/&#0*34;|&quot;/g, '"')
    .replace(/&nbsp;/g, " ");
}

function nameOf(rawTitle) {
  let s = unescapeHtml(rawTitle);
  for (const re of MARKETING) s = s.replace(re, " ");
  s = s.replace(PERSIAN, " ");
  s = s.replace(/[^A-Za-z0-9 &:._'’!?#,\-]+/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  s = s.replace(/^(19\d\d|20[0-2]\d)\s+/, "");
  s = s.replace(/\s+(19\d\d|20[0-2]\d)\s*$/, "");
  s = s.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9)]+$/g, "");
  // same normalisation as normKey() in tmdb_util.js, so cache keys match
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function yearOf(title) {
  const m = String(title || "").match(/\b(19\d\d|20\d\d)\b/g);
  if (!m) return 0;
  const y = +m[m.length - 1];
  return y >= 1900 && y <= 2028 ? y : 0;
}
function isSeries(url) {
  return /\/series\//.test(String(url || ""));
}

let indexCache = null;

let posterIndex = null;
function posters() {
  if (posterIndex) return posterIndex;
  posterIndex = { exact: new Map(), loose: new Map() };
  let cache = { items: {} };
  try {
    cache = JSON.parse(fs.readFileSync(CACHE, "utf8"));
  } catch (_) {}
  for (const [key, item] of Object.entries(cache.items || {})) {
    if (!item || item.miss || !item.p) continue;
    const parts = key.split(":");
    const media = parts[0];
    const year = parts.length > 2 ? parts[parts.length - 1] : "0";
    const name = parts.slice(1, parts.length - 1).join(":");
    posterIndex.exact.set(`${media}:${name}:${year}`, item);
    if (!posterIndex.loose.has(name)) posterIndex.loose.set(name, item);
  }
  return posterIndex;
}
function metaFor(entry) {
  const name = nameOf(entry.title);
  if (!name) return null;
  const idx = posters();
  const media = isSeries(entry.url) ? "tv" : "movie";
  const year = yearOf(entry.title);
  return idx.exact.get(`${media}:${name}:${year}`) || idx.exact.get(`${media}:${name}:0`) || idx.loose.get(name) || null;
}

// Covers from the source site, used when TMDB has none (enrich_posters.js).
let coverCache = null;
let coverMtime = 0;
function covers() {
  try {
    const file = path.join(ROOT, "posters.json");
    const st = fs.statSync(file);
    if (!coverCache || st.mtimeMs !== coverMtime) {
      coverCache = JSON.parse(fs.readFileSync(file, "utf8"));
      coverMtime = st.mtimeMs;
    }
    return coverCache;
  } catch (_) {
    return {};
  }
}
function num(v) {
  return typeof v === "number" ? v : 0;
}

// ---------- manual posters ----------
// posters_manual.json wins over every automatic cover. enrich_posters.js merges
// it into posters.json on each run, and the site reads posters.json.
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}
function writeJson(file, value) {
  fs.writeFileSync(file + ".tmp", JSON.stringify(value, null, 2));
  fs.renameSync(file + ".tmp", file);
}
// The cover that was there before a manual change, so "delete poster" can put
// the automatic cover back instead of leaving the film without one.
const PREV = path.join(ROOT, "posters_prev.json");
function setPoster(url, poster) {
  const all = readJson(POSTERS, {});
  const prev = readJson(PREV, {});
  if (!Object.prototype.hasOwnProperty.call(prev, url)) {
    prev[url] = all[url] || "";
    writeJson(PREV, prev);
  }
  const manual = readJson(MANUAL, {});
  manual[url] = poster;
  writeJson(MANUAL, manual);
  all[url] = poster;
  writeJson(POSTERS, all);
  coverCache = null;
}
function dropPoster(url) {
  const manual = readJson(MANUAL, {});
  const had = Object.prototype.hasOwnProperty.call(manual, url);
  delete manual[url];
  writeJson(MANUAL, manual);
  const prev = readJson(PREV, {});
  if (Object.prototype.hasOwnProperty.call(prev, url)) {
    const all = readJson(POSTERS, {});
    if (prev[url]) all[url] = prev[url];
    else delete all[url];
    writeJson(POSTERS, all);
    delete prev[url];
    writeJson(PREV, prev);
  }
  coverCache = null;
  return had;
}

// one card for a new post from either source
function brief(entry, source) {
  const links = (entry.downloads || []).map((d) => (typeof d === "string" ? d : d && d.url)).filter(Boolean);
  return {
    url: entry.url,
    title: unescapeHtml(entry.title || entry.url).replace(/^دانلود\s+/, ""),
    source,
    sourceUrl: entry.url,
    series: isSeries(entry.url),
    links: links.length,
    poster: covers()[entry.url] || "",
  };
}

function posterOf(url) {
  return covers()[url] || "";
}

// what the panel shows for one entry
const EDITS = path.join(ROOT, "catalog_edits.json");
const {checkMedia} = require("./media_check.cjs");
function settings() {
  const saved = fs.existsSync(EDITS) ? JSON.parse(fs.readFileSync(EDITS, "utf8")) : {};
  saved.titles ||= {};
  return saved;
}
let zCache;
function entries(cfg = settings()) {
  const time = fs.statSync(ZDATA).mtimeMs;
  if (!zCache || time !== zCache.time) zCache = {time, data:JSON.parse(fs.readFileSync(ZDATA,"utf8"))};
  const items = [];
  function add(row, origin) {
    const patch = cfg.titles[row.url] || {};
    const downloads = patch.links || row.downloads || [];
    const title = patch.title || row.title;
    const series = patch.type ? patch.type === "series" : isSeries(row.url) || /^(دانلود )?سریال/.test(title);
    items.push({...row, title, patch, origin, series, downloads,
      dub: downloads.some(x=>x && x.dub) || !!row.dub,
      hsub: downloads.some(x=>x && x.hsub) || !!row.hsub});
  }
  for (const [url, patch] of Object.entries(cfg.titles)) if (url.startsWith("manual:")) add({url}, "manual");
  for (const row of loadData()) add(row, "f2m");
  for (const row of zCache.data) add(row, "zard");
  return items;
}
function linksOf(row) {
  return (row.downloads || []).map(x=>typeof x === "string" ? {url:x} : x).filter(x=>x?.url);
}
function revision(row) {
  return crypto.createHash("sha256").update(JSON.stringify([row.patch,row.downloads])).digest("hex");
}
function webLink(s, secure=false) {
  if (typeof s !== "string" || s.length > 4096 || /[\s|]/.test(s)) return false;
  try {
    const u = new URL(s);
    return !u.username && !u.password && (u.protocol === "https:" || (!secure && u.protocol === "http:"));
  } catch {return false;}
}
function shortText(v, n) {return String(v || "").trim().slice(0,n);}
async function editApi(req, res, p, url) {
  const read = req.method === "GET" && p === "/api/editor";
  if (!read && req.method !== "POST") return send(res,405,{error:"روش نامعتبر"});
  const b = read ? Object.fromEntries(url.searchParams) : await readBody(req);
  const cfg = settings();
  const bad = error => send(res,400,{error});
  if (p === "/api/release") {
    const version = shortText(b.version,32);
    if (!version && !b.href) delete cfg.release;
    else if (!version || !webLink(b.href,true)) return bad("نسخه و لینک HTTPS لازم است");
    else cfg.release = {version, url:b.href};
    writeJson(EDITS,cfg);
    return send(res,200,{ok:true});
  }
  const row = b.url && entries(cfg).find(e=>e.url===b.url);
  if (b.url && !row) return send(res,404,{error:"عنوان پیدا نشد"});
  if (read && row) return send(res,200,{...row.patch,title:row.title, url:row.url,
    custom:!!row.patch.links, links:linksOf(row).map(x=>({...x,dub:x.dub ?? row.dub,hsub:x.hsub ?? row.hsub})), rev:revision(row)});
  if (p === "/api/health" && row) {
    const list = linksOf(row);
    const start = Math.max(0,Number(b.start) || 0);
    const checks = await Promise.all(list.slice(start,start+4).map(x=>checkMedia(x.url)));
    return send(res,200,{checks,total:list.length});
  }
  if (p !== "/api/edit") return bad("عنوان را انتخاب کنید");
  if (row && revision(row) !== b.rev) return send(res,409,{error:"اطلاعات تغییر کرده، ویرایشگر را دوباره باز کنید"});
  const id = row ? row.url : "manual:" + crypto.randomUUID();
  const title = shortText(b.title,320);
  if (!title) return bad("نام عنوان را وارد کنید");
  const patch = {title, summary:shortText(b.summary,5000), trailer:shortText(b.trailer,4096),
    featured:!!b.featured, hidden:!!b.hidden, updated:Date.now(), introEnd:Math.round(Number(b.introEnd)||0)};
  if (patch.trailer && !webLink(patch.trailer,true)) return bad("نشانی تریلر باید HTTPS باشد");
  if (patch.introEnd<0 || patch.introEnd>1800) return bad("زمان تیتراژ نامعتبر است");
  if (id.startsWith("manual:")) {
    if (!["movie","series","anime","animation","collection","other"].includes(b.type)) return bad("نوع عنوان را انتخاب کنید");
    patch.type = b.type;
    patch.poster = shortText(b.poster,4096);
    if (patch.poster && !webLink(patch.poster,true)) return bad("نشانی تصویر باید HTTPS باشد");
  } else if (title === row.title && !row.patch.title) delete patch.title;
  if (b.custom || id.startsWith("manual:")) {
    if (!Array.isArray(b.links) || b.links.length>5000) return bad("فهرست لینک نامعتبر است");
    const seen = new Set();
    patch.links = [];
    for (const [i, d] of b.links.entries()) {
      if (!webLink(d?.url) || seen.has(d.url)) return bad("لینک تکراری یا نامعتبر در ردیف " + (i+1));
      seen.add(d.url);
      patch.links.push({url:d.url, quality:shortText(d.quality,100),label:shortText(d.label,300),dub:!!d.dub,hsub:!!d.hsub});
    }
  }
  cfg.titles[id] = patch;
  writeJson(EDITS,cfg);
  return send(res,200,{ok:true,url:id});
}
function view(entry) {
  const meta = metaFor(entry);
  const downloads = linksOf(entry);
  const year = yearOf(entry.title);
  return {
    url: entry.url,
    title: unescapeHtml(entry.title).replace(/^دانلود\s+/, ""),
    titleFa: unescapeHtml(entry.title_fa || ""),
    source: entry.url,
    year,
    series: entry.series ?? isSeries(entry.url),
    origin:entry.origin, hidden:entry.patch?.hidden, featured:entry.patch?.featured,
    dub: !!entry.dub,
    hsub: !!entry.hsub,
    imdb: entry.imdb || "",
    imdbUrl: entry.imdb ? "https://www.imdb.com/title/" + entry.imdb + "/" : "",
    links: downloads.length,
    firstLink: downloads[0] ? downloads[0].url : "",
    qualities: [...new Set(downloads.map((d) => (d.quality || "").trim()).filter(Boolean))].slice(0, 6),
    poster: entry.patch?.poster || (meta && meta.p
      ? "https://wsrv.nl/?url=image.tmdb.org/t/p/w342" + meta.p + "&w=342&output=webp"
      : covers()[entry.url] || ""),
    rating: meta ? Math.round(num(meta.r) * 10) / 10 : 0,
    overview: String(entry.patch?.summary || meta?.ov || "").slice(0,220),
    titleEn: meta && meta.on ? meta.on : "",
    titleTmdb: meta && meta.n ? meta.n : "",
    added: entry.added_at || "",
  };
}

// ---------- helpers ----------
function send(res, code, body, headers) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(headers || {}),
  });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 2e6) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}
const running = new Map(); // job name -> started at

// Runs one node script in the project folder and collects its output.
function runNode(script, args, extraEnv) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [script, ...(args || [])], {
      cwd: ROOT,
      env: { ...process.env, ...(extraEnv || {}) },
      windowsHide: true,
    });
    let out = "";
    const add = (c) => {
      out += c.toString();
      if (out.length > 200000) out = out.slice(-120000);
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    child.on("close", (code) => resolve({ code, out, ms: Date.now() - started }));
    child.on("error", (e) => resolve({ code: -1, out: String(e.message), ms: Date.now() - started }));
  });
}

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

// ---------- user messages ----------
function readAnnouncement() {
  try {
    const doc = JSON.parse(fs.readFileSync(ANNOUNCEMENT_FILE, "utf8"));
    if (doc && typeof doc === "object") return { updatedAt: 0, popup: null, notification: null, ...doc };
  } catch (_) {}
  return { updatedAt: 0, popup: null, notification: null };
}
function writeAnnouncement(doc) {
  fs.writeFileSync(ANNOUNCEMENT_FILE + ".tmp", JSON.stringify(doc, null, 2));
  fs.renameSync(ANNOUNCEMENT_FILE + ".tmp", ANNOUNCEMENT_FILE);
}

// ---------- routes ----------
async function api(req, res, url) {
  const p = url.pathname;

  if (p === "/api/login" && req.method === "POST") {
    const body = await readBody(req);
    if (!safeEqual(body.user, AUTH.user) || !safeEqual(body.pass, AUTH.pass)) {
      await new Promise((r) => setTimeout(r, 400));
      return send(res, 401, { error: "نام کاربری یا رمز عبور درست نیست" });
    }
    const token = newSession();
    return send(res, 200, { ok: true }, {
      "set-cookie": `adminsession=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`,
    });
  }

  const token = sessionOf(req);
  if (!token) return send(res, 401, { error: "login required" });

  if (["/api/editor","/api/edit","/api/health","/api/release"].includes(p)) return editApi(req,res,p,url);

  if (p === "/api/logout" && req.method === "POST") {
    sessions.delete(token);
    return send(res, 200, { ok: true }, { "set-cookie": "adminsession=; Path=/; Max-Age=0" });
  }

  if (p === "/api/announcement" && req.method === "GET") {
    return send(res, 200, { ok: true, ...readAnnouncement() });
  }

  if (p === "/api/announcement" && req.method === "POST") {
    const body = await readBody(req);
    const kind = body.kind === "notification" ? "notification" : body.kind === "popup" ? "popup" : null;
    if (!kind) return send(res, 400, { error: "نوع پیام نامعتبر است" });
    const doc = readAnnouncement();
    if (body.clear) {
      if (doc[kind]) doc[kind] = { ...doc[kind], active: false };
      doc.updatedAt = Date.now();
      writeAnnouncement(doc);
      return send(res, 200, { ok: true, published: false, ...doc });
    }
    const title = String(body.title || "").trim().slice(0, 120);
    const notice = String(body.body || "").trim().slice(0, 2000);
    const href = String(body.url || "").trim();
    if (!notice) return send(res, 400, { error: "متن پیام را بنویس" });
    if (href && !/^https?:\/\//i.test(href)) return send(res, 400, { error: "لینک باید با http یا https شروع شود" });
    doc[kind] = {
      id: Date.now().toString(36) + crypto.randomBytes(2).toString("hex"),
      title,
      body: notice,
      url: href,
      active: true,
      createdAt: new Date().toISOString(),
    };
    doc.updatedAt = Date.now();
    writeAnnouncement(doc);
    // Publish right away so the apps and the site can read the new message.
    let published = false;
    let output = "";
    const wrangler = wranglerPath();
    if (wrangler && !running.has("deploy") && !running.has("publish")) {
      running.set("deploy", Date.now());
      try {
        const r = await runNode(wrangler, ["pages", "deploy", "site", "--project-name", "mylib-site", "--commit-dirty=true"]);
        published = r.code === 0;
        output = r.out.split("\n").filter(Boolean).slice(-5).join("\n");
      } finally {
        running.delete("deploy");
      }
    }
    return send(res, 200, { ok: true, published, output, ...doc });
  }

  if (p === "/api/stats") {
    const cfg = settings();
    const list = entries(cfg);
    const data = {
      empty:list.filter(e=>!e.downloads.length).length,
      featured:list.filter(e=>e.patch.featured && !e.patch.hidden).length,
      release:cfg.release || null,
      entries: list.length,
      links: list.reduce((n, e) => n + (e.downloads || []).length, 0),
      dub: list.filter((e) => e.dub).length,
      hsub: list.filter((e) => e.hsub).length,
      imdb: list.filter((e) => e.imdb).length,
      titleFa: list.filter((e) => e.title_fa).length,
      built: null,
      titles: null,
      siteLinks: null,
      lastRun: null,
      running: [...running.keys()],
    };
    try {
      const indexFile = path.join(ROOT, "site", "data-index.js");
      const st = fs.statSync(indexFile);
      if (!indexCache || indexCache.mtime !== st.mtimeMs) {
        const src = fs.readFileSync(indexFile, "utf8");
        const m = src.match(/window\.LIB_META=(\{[\s\S]*?\});/);
        indexCache = { mtime: st.mtimeMs, meta: m ? JSON.parse(m[1]) : null };
      }
      const meta = indexCache.meta || {};
      data.titles = meta.titles != null ? meta.titles : null;
      data.siteLinks = meta.links != null ? meta.links : null;
      data.built = st.mtime.toISOString();
    } catch (_) {}
    try {
      const lines = fs.readFileSync(LOG, "utf8").trim().split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        if (/=====\s*end/.test(lines[i]) || /=====\s*start/.test(lines[i])) {
          data.lastRun = lines[i].trim();
          break;
        }
      }
    } catch (_) {}
    return send(res, 200, data);
  }

  if (p === "/api/items") {
    const q = String(url.searchParams.get("q") || "").trim().toLowerCase();
    const filter = String(url.searchParams.get("filter") || "");
    const page = Math.max(1, Number(url.searchParams.get("page") || 1));
    let list = entries();
    if (q) {
      list = list.filter((e) => {
        const hay = `${e.title || ""} ${e.title_fa || ""} ${e.url || ""} ${e.imdb || ""}`.toLowerCase();
        return hay.includes(q);
      });
    }
    if (filter === "dub") list = list.filter((e) => e.dub);
    else if (filter === "hsub") list = list.filter((e) => e.hsub);
    else if (filter === "nolinks") list = list.filter((e) => !(e.downloads || []).length);
    else if (filter === "series") list = list.filter((e) => e.series);
    else if (filter === "featured") list = list.filter(e=>e.patch.featured);
    else if (filter === "hidden") list = list.filter(e=>e.patch.hidden);
    else if (filter === "manual") list = list.filter(e=>e.origin==="manual");
    else if (filter === "anime") list = list.filter(e=>e.patch.type==="anime" || /انیمه/.test(e.title));
    else if (filter === "movie") list = list.filter((e) => !e.series);
    list = list.slice().sort((a, b) => String(b.url).localeCompare(String(a.url)));
    const total = list.length;
    const items = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(view);
    return send(res, 200, { total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), items });
  }

  if (p === "/api/delete" && req.method === "POST") {
    const body = await readBody(req);
    const target = String(body.url || "");
    const list = loadData()
      .slice()
      .filter((e) => e.url !== target);
    if (list.length === loadData().length) return send(res, 404, { error: "پیدا نشد" });
    await saveData(list);
    return send(res, 200, { ok: true, removed: target, left: list.length });
  }

  if (p === "/api/add" && req.method === "POST") {
    const body = await readBody(req);
    let target = String(body.url || "").trim();

    // zardfilm pages go into zardfilm_links.json with structured links
    if (/zardfilm\.(in|com)/i.test(target)) {
      if (!/^https?:\/\//i.test(target)) target = "https://zardfilm.in" + (target.startsWith("/") ? "" : "/") + target;
      const zlist = readJson(ZDATA, []);
      if (zlist.some((e) => e.url === target)) return send(res, 409, { error: "این مطلب از قبل در فهرست است" });
      let zhtml;
      try {
        zhtml = await fetchText(target, 3);
      } catch (e) {
        return send(res, 502, { error: "دریافت صفحه ناموفق بود: " + e.message });
      }
      const { extractTitle: zTitle, extractDownloads: zDownloads } = require("./zardfilm_lib.js");
      const zlinks = zDownloads(zhtml);
      if (!zlinks.length) return send(res, 422, { error: "هیچ لینک دانلودی در آن صفحه پیدا نشد" });
      const zentry = { url: target, title: zTitle(zhtml) || target, downloads: zlinks, error: null };
      zlist.push(zentry);
      zlist.sort((a, b) => String(a.url).localeCompare(String(b.url)));
      writeJson(ZDATA, zlist);
      return send(res, 200, { ok: true, item: brief(zentry, "زردفیلم") });
    }

    if (!/^https?:\/\//i.test(target)) target = "https://www.f2mland.top" + (target.startsWith("/") ? "" : "/") + target;
    if (!/f2mland\.top|myf2ms\.top/i.test(target)) return send(res, 400, { error: "فقط لینک f2mland.top، myf2ms.top یا zardfilm.in پذیرفته می‌شود" });
    const list = loadData();
    if (list.some((e) => e.url === target)) return send(res, 409, { error: "این مطلب از قبل در فهرست است" });
    let html;
    try {
      html = await fetchText(target, 3);
    } catch (e) {
      return send(res, 502, { error: "دریافت صفحه ناموفق بود: " + e.message });
    }
    const downloads = extractDownloads(html);
    if (!downloads.length) return send(res, 422, { error: "هیچ لینک دانلودی در آن صفحه پیدا نشد" });
    const title = extractTitle(html) || target;
    const entry = { url: target, title, downloads };
    // tags from the page title and from the file names, the same words the site uses
    const sig = title + " " + downloads.map((d) => `${d.url} ${d.quality || ""} ${d.label || ""}`).join(" ");
    if (/دوبله|دوزبانه|dubbed|\b2dub|dual[.\-_ ]?audio/i.test(sig)) entry.dub = true;
    if (/چسبیده|هاردساب|hardsub|hard[.\-_ ]?sub/i.test(sig)) entry.hsub = true;
    const imdb = html.match(/imdb\.com\/title\/(tt\d+)/i) || html.match(/\b(tt\d{7,10})\b/);
    if (imdb) entry.imdb = imdb[1];
    entry.added_at = new Date().toISOString().slice(0, 10);
    list.push(entry);
    list.sort((a, b) => String(a.url).localeCompare(String(b.url)));
    await saveData(list);
    return send(res, 200, { ok: true, item: view(entry) });
  }

  if (p === "/api/search-new" && req.method === "POST") {
    if (running.has("search")) return send(res, 429, { error: "یک جست‌وجو در حال اجراست" });
    running.set("search", Date.now());
    try {
      const before = new Set(loadData().map((e) => e.url));
      const r = await runNode("refresh_f2mland.js", [], { REFRESH_MAX_NEW: process.env.REFRESH_MAX_NEW || "200" });
      dataCache = null; // the file changed under us
      const after = loadData();
      const fresh = after.filter((e) => !before.has(e.url));
      const items = fresh.sort((a, b) => String(b.url).localeCompare(String(a.url))).map(view);
      return send(res, 200, {
        ok: r.code === 0,
        code: r.code,
        ms: r.ms,
        added: items.length,
        checked: after.length,
        items,
        output: r.out.split("\n").filter(Boolean).slice(-12).join("\n"),
      });
    } finally {
      running.delete("search");
    }
  }

  if (p === "/api/build" && req.method === "POST") {
    if (running.has("build")) return send(res, 429, { error: "یک ساخت در حال اجراست" });
    running.set("build", Date.now());
    try {
      const r = await runNode("build_site.js", []);
      return send(res, 200, { ok: r.code === 0, code: r.code, ms: r.ms, output: r.out.split("\n").filter(Boolean).slice(-8).join("\n") });
    } finally {
      running.delete("build");
    }
  }

  if (p === "/api/deploy" && req.method === "POST") {
    if (running.has("deploy")) return send(res, 429, { error: "یک انتشار در حال اجراست" });
    const wrangler = wranglerPath();
    if (!wrangler) return send(res, 500, { error: "wrangler پیدا نشد. npm install -g wrangler" });
    running.set("deploy", Date.now());
    try {
      const r = await runNode(wrangler, ["pages", "deploy", "site", "--project-name", "mylib-site", "--commit-dirty=true"]);
      return send(res, 200, { ok: r.code === 0, code: r.code, ms: r.ms, output: r.out.split("\n").filter(Boolean).slice(-8).join("\n") });
    } finally {
      running.delete("deploy");
    }
  }

  if (p === "/api/check-sources" && req.method === "POST") {
    if (running.has("sources")) return send(res, 429, { error: "یک بررسی منابع در حال اجراست" });
    running.set("sources", Date.now());
    try {
      const beforeZ = new Set(readJson(ZDATA, []).map((e) => e.url));
      const beforeF = new Set(loadData().map((e) => e.url));
      const z = await runNode("refresh_zardfilm.js", []);
      const f = await runNode("refresh_f2mland.js", []);
      dataCache = null; // f2mland file changed under us
      const newZ = readJson(ZDATA, []).filter((e) => !beforeZ.has(e.url));
      const newF = loadData().filter((e) => !beforeF.has(e.url));
      const items = [
        ...newZ.map((e) => brief(e, "زردفیلم")),
        ...newF.map((e) => brief(e, "f2mland")),
      ];
      return send(res, 200, {
        ok: z.code === 0 && f.code === 0,
        added: items.length,
        perSource: { zardfilm: newZ.length, f2mland: newF.length },
        zardfilmTotal: readJson(ZDATA, []).length,
        f2mlandTotal: loadData().length,
        items,
        output: (z.out + "\n" + f.out).split("\n").filter(Boolean).slice(-14).join("\n"),
      });
    } finally {
      running.delete("sources");
    }
  }

  if (p === "/api/poster" && req.method === "POST") {
    const body = await readBody(req);
    const url = String(body.url || "").trim();
    const poster = String(body.poster || "").trim();
    if (!url) return send(res, 400, { error: "نشانی مطلب لازم است" });
    if (!/^https?:\/\//i.test(poster)) return send(res, 400, { error: "نشانی عکس باید با http یا https شروع شود" });
    setPoster(url, poster);
    return send(res, 200, { ok: true, url, poster });
  }

  if (p === "/api/poster-upload" && req.method === "POST") {
    const body = await readBody(req);
    const url = String(body.url || "").trim();
    if (!url) return send(res, 400, { error: "نشانی مطلب لازم است" });
    const raw = String(body.data || "");
    const m = raw.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!m) return send(res, 400, { error: "فقط عکس jpg، png یا webp پذیرفته می‌شود" });
    const buf = Buffer.from(m[2].replace(/\s/g, ""), "base64");
    if (buf.length > 6 * 1024 * 1024) return send(res, 413, { error: "حجم عکس بیشتر از ۶ مگابایت است" });
    const ext = m[1] === "jpeg" ? "jpg" : m[1];
    try { fs.mkdirSync(IMG_DIR, { recursive: true }); } catch (_) {}
    const name = "p-" + crypto.createHash("sha1").update(url + buf.length + Date.now()).digest("hex").slice(0, 16) + "." + ext;
    fs.writeFileSync(path.join(IMG_DIR, name), buf);
    const poster = SITE_ORIGIN + "/img/" + name;
    setPoster(url, poster);
    return send(res, 200, { ok: true, url, poster });
  }

  if (p === "/api/poster-delete" && req.method === "POST") {
    const body = await readBody(req);
    const url = String(body.url || "").trim();
    if (!url) return send(res, 400, { error: "نشانی مطلب لازم است" });
    const had = dropPoster(url);
    return send(res, 200, { ok: true, url, removed: had });
  }

  if (p === "/api/publish" && req.method === "POST") {
    if (running.has("publish")) return send(res, 429, { error: "یک ساخت و انتشار در حال اجراست" });
    const wrangler = wranglerPath();
    if (!wrangler) return send(res, 500, { error: "wrangler پیدا نشد. npm install -g wrangler" });
    running.set("publish", Date.now());
    try {
      const b = await runNode("build_site.js", []);
      if (b.code !== 0) return send(res, 200, { ok: false, stage: "build", output: b.out.split("\n").filter(Boolean).slice(-8).join("\n") });
      const d = await runNode(wrangler, ["pages", "deploy", "site", "--project-name", "mylib-site", "--commit-dirty=true"]);
      return send(res, 200, {
        ok: d.code === 0,
        stage: "deploy",
        ms: b.ms + d.ms,
        output: d.out.split("\n").filter(Boolean).slice(-8).join("\n"),
      });
    } finally {
      running.delete("publish");
    }
  }

  if (p === "/api/log") {
    let text = "";
    try {
      text = fs.readFileSync(LOG, "utf8").trim().split("\n").slice(-60).join("\n");
    } catch (_) {}
    return send(res, 200, { text });
  }

  return send(res, 404, { error: "not found" });
}

function wranglerPath() {
  const candidates = [
    path.join(process.env.APPDATA || "", "npm", "node_modules", "wrangler", "bin", "wrangler.js"),
    path.join(process.env.ProgramFiles || "", "nodejs", "node_modules", "wrangler", "bin", "wrangler.js"),
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (_) {}
  }
  return null;
}

// ---------- static files ----------
const PAGES = {
  "/": path.join(ROOT, "admin", "index.html"),
  "/index.html": path.join(ROOT, "admin", "index.html"),
  "/admin.css": path.join(ROOT, "admin", "admin.css"),
  "/admin.js": path.join(ROOT, "admin", "admin.js"),
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://" + HOST + ":" + PORT);
  try {
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    const file = PAGES[url.pathname];
    if (!file || !fs.existsSync(file)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      return res.end("not found");
    }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "text/plain; charset=utf-8", "cache-control": "no-store" });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error("request failed:", e);
    if (!res.headersSent) send(res, 500, { error: String(e.message || e) });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`admin panel: http://${HOST}:${PORT}`);
  console.log("Login details in", AUTH_FILE);
});
