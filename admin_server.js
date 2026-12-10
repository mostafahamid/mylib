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
const PAGE_SIZE = 24;

// ---------- login ----------
function loadAuth() {
  try {
    const a = JSON.parse(fs.readFileSync(AUTH_FILE, "utf8"));
    if (a.user && a.pass) return a;
  } catch (_) {}
  const auth = { user: "admin", pass: "Mylib@2026" };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2));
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

// what the panel shows for one entry
function view(entry) {
  const meta = metaFor(entry);
  const downloads = (entry.downloads || []).filter((d) => d && d.url);
  const year = yearOf(entry.title);
  return {
    url: entry.url,
    title: unescapeHtml(entry.title).replace(/^دانلود\s+/, ""),
    titleFa: unescapeHtml(entry.title_fa || ""),
    source: entry.url,
    year,
    series: isSeries(entry.url),
    dub: !!entry.dub,
    hsub: !!entry.hsub,
    imdb: entry.imdb || "",
    imdbUrl: entry.imdb ? "https://www.imdb.com/title/" + entry.imdb + "/" : "",
    links: downloads.length,
    firstLink: downloads[0] ? downloads[0].url : "",
    qualities: [...new Set(downloads.map((d) => (d.quality || "").trim()).filter(Boolean))].slice(0, 6),
    poster: meta && meta.p
      ? "https://wsrv.nl/?url=image.tmdb.org/t/p/w342" + meta.p + "&w=342&output=webp"
      : covers()[entry.url] || "",
    rating: meta ? Math.round(num(meta.r) * 10) / 10 : 0,
    overview: meta ? String(meta.ov || "").slice(0, 220) : "",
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

  if (p === "/api/logout" && req.method === "POST") {
    sessions.delete(token);
    return send(res, 200, { ok: true }, { "set-cookie": "adminsession=; Path=/; Max-Age=0" });
  }

  if (p === "/api/stats") {
    const list = loadData();
    const data = {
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
    let list = loadData();
    if (q) {
      list = list.filter((e) => {
        const hay = `${e.title || ""} ${e.title_fa || ""} ${e.url || ""} ${e.imdb || ""}`.toLowerCase();
        return hay.includes(q);
      });
    }
    if (filter === "dub") list = list.filter((e) => e.dub);
    else if (filter === "hsub") list = list.filter((e) => e.hsub);
    else if (filter === "nolinks") list = list.filter((e) => !(e.downloads || []).length);
    else if (filter === "series") list = list.filter((e) => isSeries(e.url));
    else if (filter === "movie") list = list.filter((e) => !isSeries(e.url));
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
    if (!/^https?:\/\//i.test(target)) target = "https://www.f2mland.top" + (target.startsWith("/") ? "" : "/") + target;
    if (!/f2mland\.top|myf2ms\.top/i.test(target)) return send(res, 400, { error: "فقط لینک f2mland.top یا myf2ms.top پذیرفته می‌شود" });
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
  console.log(`user: ${AUTH.user}   password: ${AUTH.pass}   (change it in admin_auth.json)`);
});
