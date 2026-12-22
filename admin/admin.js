// Admin panel script. Talks to admin_server.js on the same origin.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let state = { q: "", filter: "", page: 1 };

async function api(path, body) {
  const opt = body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(path, opt);
  let data = {};
  try {
    data = await res.json();
  } catch (_) {}
  if (res.status === 401) {
    showLogin();
    throw new Error("login required");
  }
  if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
  return data;
}

function showLogin() {
  $("panel").hidden = true;
  $("login").hidden = false;
}
function showPanel() {
  $("login").hidden = true;
  $("panel").hidden = false;
  loadStats();
  loadItems();
  loadLog();
  loadAnnouncement();
}

// ---------- login ----------
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginError").textContent = "";
  try {
    await api("/api/login", { user: $("user").value, pass: $("pass").value });
    $("pass").value = "";
    showPanel();
  } catch (err) {
    $("loginError").textContent = err.message;
  }
});
$("logout").addEventListener("click", async () => {
  try {
    await api("/api/logout", {});
  } catch (_) {}
  showLogin();
});

// ---------- stats ----------
function card(value, label) {
  return `<div class="stat"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
}
async function loadStats() {
  try {
    const s = await api("/api/stats");
    $("appVersion").value = s.release?.version || "";
    $("appUrl").value = s.release?.url || "";
    const built = s.built ? new Date(s.built).toLocaleString("fa-IR") : "—";
    $("stats").innerHTML = [
      card(s.titles != null ? s.titles.toLocaleString("fa-IR") : "—", "عنوان در سایت"),
      card(s.siteLinks != null ? s.siteLinks.toLocaleString("fa-IR") : "—", "لینک در سایت"),
      card(s.entries.toLocaleString("fa-IR"), "مطلب منبع"),
      card(s.links.toLocaleString("fa-IR"), "لینک دانلود"),
      card(s.dub.toLocaleString("fa-IR"), "دوبله"),
      card(s.hsub.toLocaleString("fa-IR"), "زیرنویس‌دار"),
      card(s.empty.toLocaleString("fa-IR"), "مطلب بدون لینک"),
      card(s.featured.toLocaleString("fa-IR"), "بنر منتخب"),
      card(built, "آخرین ساخت"),
    ].join("");
    if (s.lastRun) {
      const stamp = (s.lastRun.match(/\d{4}-\d\d-\d\dT[\d:]+Z/) || [""])[0];
      const when = stamp ? new Date(stamp).toLocaleString("fa-IR") : s.lastRun;
      const done = /\bend\b/.test(s.lastRun);
      const fail = (s.lastRun.match(/failures\s*=\s*(\d+)/) || [])[1];
      const state = !done ? "در حال اجرا" : fail && fail !== "0" ? `پایان با ${fail} خطا` : "پایان موفق";
      $("job").textContent = `آخرین اجرای خودکار: ${when} — ${state}`;
    }
  } catch (err) {
    $("stats").innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

// ---------- list ----------
function itemCard(it, fresh) {
  const tags = [];
  if (it.hidden) tags.push('<span class="tag">مخفی</span>');
  if (it.featured) tags.push('<span class="tag hsub">بنر منتخب</span>');
  if (it.dub) tags.push('<span class="tag dub">دوبله</span>');
  if (it.hsub) tags.push('<span class="tag hsub">زیرنویس‌دار</span>');
  if (it.series) tags.push('<span class="tag">سریال</span>');
  if (it.year) tags.push('<span class="tag">' + esc(it.year) + "</span>");
  if (it.rating) tags.push('<span class="tag">⭐ ' + esc(it.rating) + "</span>");
  if (it.imdbUrl) tags.push(`<a class="tag im" href="${esc(it.imdbUrl)}" target="_blank" rel="noopener">IMDb</a>`);
  tags.push('<span class="tag">' + it.links + " لینک</span>");

  const poster = it.poster
    ? `<img src="${esc(it.poster)}" data-img="${esc(it.url)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph',textContent:'بدون عکس'}))">`
    : `<div class="ph" data-img="${esc(it.url)}">بدون عکس</div>`;

  const dl = it.firstLink
    ? `<a class="dl" href="${esc(it.firstLink)}" target="_blank" rel="noopener">دانلود</a>`
    : "";
  const all = it.origin !== "manual" ? `<a href="${esc(it.source)}" target="_blank" rel="noopener">صفحهٔ منبع</a>` : "";

  return `<article class="card" data-url="${esc(it.url)}">
    ${poster}
    <div>
      <h3>${esc(it.title)}</h3>
      ${it.titleFa && it.titleFa !== it.title ? `<p class="fa">${esc(it.titleFa)}</p>` : ""}
      ${it.overview ? `<p class="overview">${esc(it.overview)}</p>` : ""}
      <div class="meta">${tags.join("")}</div>
      <div class="row">${dl}${all}
        <button class="pos" data-edit="${esc(it.url)}">ویرایش و بررسی لینک</button>
        <button class="pos" data-pos="${esc(it.url)}" data-pos-title="${esc(it.title)}" data-pos-img="${esc(it.poster || "")}">عکس</button>
        <button class="posdel" data-posdel="${esc(it.url)}">حذف عکس</button>
        ${fresh || it.origin !== "f2m" ? "" : '<button class="del" data-del="' + esc(it.url) + '">حذف</button>'}
      </div>
    </div>
  </article>`;
}

async function loadItems() {
  try {
    const r = await api(`/api/items?q=${encodeURIComponent(state.q)}&filter=${state.filter}&page=${state.page}`);
    $("grid").innerHTML = r.items.map((it) => itemCard(it, false)).join("") || '<p class="count">چیزی پیدا نشد.</p>';
    $("total").textContent = r.total.toLocaleString("fa-IR") + " مطلب";
    $("pageInfo").textContent = "صفحهٔ " + r.page + " از " + r.pages;
    $("prev").disabled = r.page <= 1;
    $("next").disabled = r.page >= r.pages;
  } catch (err) {
    $("grid").innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

$("grid").addEventListener("click", async (e) => {
  const edit = e.target.closest("[data-edit]");
  if (edit) return openEditor(edit.dataset.edit);
  if (cardClick(e, loadItems)) return;
  const btn = e.target.closest("[data-del]");
  if (!btn) return;
  if (!confirm("این مطلب از فهرست منبع حذف شود؟")) return;
  btn.disabled = true;
  try {
    await api("/api/delete", { url: btn.getAttribute("data-del") });
    await loadItems();
    await loadStats();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
  }
});

// ---------- poster editor ----------
let posUrl = "";

function openPoster(url, title, poster) {
  posUrl = url;
  $("pdlgTitle").textContent = title || url;
  $("pdlgUrl").value = /^https?:\/\//i.test(poster || "") ? poster : "";
  $("pdlgFile").value = "";
  $("pdlgMsg").textContent = "";
  $("pdlgSave").disabled = false;
  const img = $("pdlgImg");
  if (poster) {
    img.src = poster;
    img.hidden = false;
  } else {
    img.removeAttribute("src");
    img.hidden = true;
  }
  $("pdlg").showModal();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 6 * 1024 * 1024) return reject(new Error("حجم عکس بیشتر از ۶ مگابایت است"));
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ""));
    fr.onerror = () => reject(new Error("خواندن فایل ناموفق بود"));
    fr.readAsDataURL(file);
  });
}

function paintPoster(url, poster) {
  for (const el of document.querySelectorAll("[data-img]")) {
    if (el.getAttribute("data-img") !== url) continue;
    if (!poster) {
      const ph = document.createElement("div");
      ph.className = "ph";
      ph.setAttribute("data-img", url);
      ph.textContent = "بدون عکس";
      el.replaceWith(ph);
    } else {
      const img = document.createElement("img");
      img.src = poster;
      img.alt = "";
      img.setAttribute("data-img", url);
      el.replaceWith(img);
    }
  }
}

$("pdlgSave").addEventListener("click", async () => {
  $("pdlgSave").disabled = true;
  $("pdlgMsg").textContent = "ذخیره…";
  try {
    let r;
    const file = $("pdlgFile").files[0];
    if (file) {
      const data = await readFileAsDataUrl(file);
      r = await api("/api/poster-upload", { url: posUrl, data });
    } else {
      const poster = $("pdlgUrl").value.trim();
      if (!poster) throw new Error("نشانی عکس را بگذار یا یک عکس انتخاب کن");
      r = await api("/api/poster", { url: posUrl, poster });
    }
    $("pdlgImg").src = r.poster;
    $("pdlgImg").hidden = false;
    $("pdlgMsg").textContent = "ذخیره شد. برای دیدن روی سایت، «ساخت و انتشار» را بزن.";
    paintPoster(posUrl, r.poster);
  } catch (err) {
    $("pdlgMsg").textContent = err.message;
  } finally {
    $("pdlgSave").disabled = false;
  }
});

$("pdlgDel").addEventListener("click", async () => {
  $("pdlgMsg").textContent = "حذف…";
  try {
    await api("/api/poster-delete", { url: posUrl });
    $("pdlgImg").removeAttribute("src");
    $("pdlgImg").hidden = true;
    $("pdlgUrl").value = "";
    paintPoster(posUrl, "");
    $("pdlgMsg").textContent = "عکس دستی حذف شد. ساخت و انتشار را بزن.";
  } catch (err) {
    $("pdlgMsg").textContent = err.message;
  }
});

$("pdlgClose").addEventListener("click", () => $("pdlg").close());

function cardClick(e, reload) {
  const pos = e.target.closest("[data-pos]");
  if (pos) {
    openPoster(pos.getAttribute("data-pos"), pos.getAttribute("data-pos-title") || "", pos.getAttribute("data-pos-img") || "");
    return true;
  }
  const posDel = e.target.closest("[data-posdel]");
  if (posDel) {
    const url = posDel.getAttribute("data-posdel");
    if (!confirm("عکس دستی این عنوان حذف شود؟")) return true;
    api("/api/poster-delete", { url })
      .then(() => { paintPoster(url, ""); if (reload) reload(); })
      .catch((err) => alert(err.message));
    return true;
  }
  return false;
}

$("sourcesList").addEventListener("click", (e) => { cardClick(e, null); });

// ---------- search / filters ----------
let timer = null;
$("q").addEventListener("input", () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    state.q = $("q").value.trim();
    state.page = 1;
    loadItems();
  }, 300);
});
$("filters").addEventListener("click", (e) => {
  const b = e.target.closest(".chip");
  if (!b) return;
  for (const c of $("filters").children) c.classList.remove("on");
  b.classList.add("on");
  state.filter = b.getAttribute("data-filter");
  state.page = 1;
  loadItems();
});
$("prev").addEventListener("click", () => {
  state.page = Math.max(1, state.page - 1);
  loadItems();
});
$("next").addEventListener("click", () => {
  state.page += 1;
  loadItems();
});

// ---------- messages to users ----------
function showAnnouncementStates(popup, notification) {
  const text = (item) => item && item.active
    ? "پیام فعال: " + (item.title ? item.title + " — " : "") + item.body.slice(0, 60)
    : "پیام فعالی نیست.";
  $("popupState").textContent = text(popup);
  $("notifyState").textContent = text(notification);
}
async function loadAnnouncement() {
  try {
    const r = await api("/api/announcement");
    showAnnouncementStates(r.popup, r.notification);
  } catch (_) {}
}
async function sendAnnouncement(kind, ids, stateId, btn) {
  const title = $(ids.title).value.trim();
  const body = $(ids.body).value.trim();
  const url = $(ids.url).value.trim();
  if (!body) {
    $(stateId).textContent = "متن پیام را بنویس";
    return;
  }
  btn.disabled = true;
  $(stateId).textContent = "در حال ارسال و انتشار روی سایت…";
  try {
    const r = await api("/api/announcement", { kind, title, body, url });
    showAnnouncementStates(r.popup, r.notification);
    $(stateId).textContent = r.published
      ? "ارسال شد و روی سایت منتشر شد."
      : "ذخیره شد. برای رسیدن به کاربران، «انتشار روی سایت» را بزن.";
    $(ids.title).value = "";
    $(ids.body).value = "";
    $(ids.url).value = "";
  } catch (err) {
    $(stateId).textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}
async function clearAnnouncement(kind, stateId, btn) {
  btn.disabled = true;
  try {
    const r = await api("/api/announcement", { kind, clear: true });
    showAnnouncementStates(r.popup, r.notification);
    $(stateId).textContent = "حذف شد. برای اعمال روی سایت، «انتشار روی سایت» را بزن.";
  } catch (err) {
    $(stateId).textContent = err.message;
  } finally {
    btn.disabled = false;
  }
}
$("popupForm").addEventListener("submit", (e) => {
  e.preventDefault();
  sendAnnouncement("popup", { title: "popupTitle", body: "popupBody", url: "popupUrl" }, "popupState", e.submitter || $("popupForm").querySelector("button[type=submit], button:not([type])"));
});
$("notifyForm").addEventListener("submit", (e) => {
  e.preventDefault();
  sendAnnouncement("notification", { title: "notifyTitle", body: "notifyBody", url: "notifyUrl" }, "notifyState", e.submitter || $("notifyForm").querySelector("button[type=submit], button:not([type])"));
});
$("popupStop").addEventListener("click", (e) => clearAnnouncement("popup", "popupState", e.currentTarget));
$("notifyStop").addEventListener("click", (e) => clearAnnouncement("notification", "notifyState", e.currentTarget));

// ---------- jobs ----------
const JOBS = ["checkSources", "searchNew", "build", "deploy", "publish"];
function busy(text) {
  $("job").textContent = text;
  for (const id of JOBS) $(id).disabled = true;
}
function idle(text) {
  $("job").textContent = text || "";
  for (const id of JOBS) $(id).disabled = false;
}

// a card for a post that comes from one of the sources (f2mland or zardfilm)
function briefCard(it) {
  const poster = it.poster
    ? `<img src="${esc(it.poster)}" data-img="${esc(it.url)}" alt="" loading="lazy">`
    : `<div class="ph" data-img="${esc(it.url)}">بدون عکس</div>`;
  return `<article class="card" data-url="${esc(it.url)}">
    ${poster}
    <div>
      <h3>${esc(it.title)}</h3>
      <div class="meta">
        <span class="tag">${esc(it.source || "")}</span>
        ${it.series ? '<span class="tag">سریال</span>' : ""}
        <span class="tag">${it.links} لینک</span>
      </div>
      <div class="row">
        <a href="${esc(it.sourceUrl || it.url)}" target="_blank" rel="noopener">صفحهٔ منبع</a>
        <button class="pos" data-pos="${esc(it.url)}" data-pos-title="${esc(it.title)}" data-pos-img="${esc(it.poster || "")}">عکس</button>
        <button class="posdel" data-posdel="${esc(it.url)}">حذف عکس</button>
      </div>
    </div>
  </article>`;
}

$("checkSources").addEventListener("click", async () => {
  busy("بررسی زردفیلم و f2mland… چند دقیقه طول می‌کشد.");
  try {
    const r = await api("/api/check-sources", {});
    const z = r.perSource.zardfilm;
    const f = r.perSource.f2mland;
    $("sources").hidden = false;
    $("sourcesCount").textContent = "(" + r.added + " مورد جدید)";
    $("sourcesMsg").textContent = `زردفیلم: ${z} تازه از ${r.zardfilmTotal} — f2mland: ${f} تازه از ${r.f2mlandTotal}. اگر عدد تازه بیشتر از صفر است، «ساخت و انتشار» را بزن.`;
    $("sourcesList").innerHTML = r.items.map(briefCard).join("") || '<p class="count">مطلب تازه‌ای نبود. هر دو منبع به‌روز است.</p>';
    idle("بررسی منابع تمام شد.");
    await loadStats();
    if (r.added) $("sources").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    idle("خطا: " + err.message);
  }
});

$("publish").addEventListener("click", async () => {
  busy("ساخت و انتشار…");
  try {
    const r = await api("/api/publish", {});
    idle(r.ok ? "ساخت و انتشار تمام شد." : "خطا در مرحلهٔ " + (r.stage || "ساخت"));
    await loadStats();
    await loadLog();
  } catch (err) {
    idle("خطا: " + err.message);
  }
});

$("searchNew").addEventListener("click", async () => {
  busy("جست‌وجوی منبع… چند دقیقه طول می‌کشد.");
  try {
    const r = await api("/api/search-new", {});
    $("fresh").hidden = false;
    $("freshCount").textContent = "(" + r.added + " مورد جدید)";
    $("freshList").innerHTML = r.items.map((it) => itemCard(it, true)).join("") || '<p class="count">مطلب تازه‌ای نبود. فهرست به‌روز است.</p>';
    idle(`جست‌وجو تمام شد: ${r.added} مورد جدید در ${Math.round(r.ms / 1000)} ثانیه.`);
    await loadStats();
    await loadItems();
    if (r.added) $("fresh").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    idle("خطا: " + err.message);
  }
});

$("build").addEventListener("click", async () => {
  busy("ساخت سایت…");
  try {
    const r = await api("/api/build", {});
    idle(r.ok ? "ساخت تمام شد. برای دیدن روی سایت، انتشار را بزن." : "ساخت خطا داد.");
    await loadStats();
  } catch (err) {
    idle("خطا: " + err.message);
  }
});

$("deploy").addEventListener("click", async () => {
  busy("انتشار روی Cloudflare…");
  try {
    const r = await api("/api/deploy", {});
    idle(r.ok ? "انتشار تمام شد." : "انتشار خطا داد.");
  } catch (err) {
    idle("خطا: " + err.message);
  }
});

// ---------- add ----------
$("addBtn").addEventListener("click", async () => {
  const url = $("addUrl").value.trim();
  if (!url) return;
  $("addBtn").disabled = true;
  $("addMsg").textContent = "در حال خواندن صفحه…";
  try {
    const r = await api("/api/add", { url });
    $("addMsg").textContent = "افزوده شد: " + r.item.title + " — " + r.item.links + " لینک. برای دیدن روی سایت، «ساخت سایت» را بزن.";
    $("addUrl").value = "";
    await loadItems();
    await loadStats();
  } catch (err) {
    $("addMsg").textContent = err.message;
  } finally {
    $("addBtn").disabled = false;
  }
});

// ---------- log ----------
async function loadLog() {
  try {
    const r = await api("/api/log");
    $("logText").textContent = r.text || "—";
  } catch (_) {}
}

// start
api("/api/stats")
  .then(showPanel)
  .catch(() => showLogin());

// Keep source links intact unless the override is explicit.
let editing, offset;
const fields = ["title","summary","type","poster","trailer","introEnd","featured","hidden","custom"];
const field = k => $("edit"+(k==="introEnd" ? "Intro" : k[0].toUpperCase()+k.slice(1)));
async function openEditor(url) {
  try {
    const item = url ? await api("/api/editor?url="+encodeURIComponent(url)) : {links:[],custom:true};
    editing = item;
    const manual = !url || url.startsWith("manual:");
    $("manualFields").hidden = !manual;
    for (const k of fields) {
      const el = field(k);
      if (el.type==="checkbox") el.checked=!!item[k];
      else el.value=item[k] || (k==="type"?"movie":k==="introEnd"?0:"");
    }
    $("editCustom").disabled = manual;
    $("editLinks").value = item.links.map(x=>[x.url,x.quality || "",
      [x.dub && "دوبله", x.hsub && "چسبیده"].filter(Boolean).join(" "),x.label || ""]
      .map(s=>s.replace(/[\n\r|]/g," ")).join(" | ")).join("\n");
    $("editLinks").readOnly = !item.custom;
    $("editMsg").textContent = $("checks").textContent = "";
    $("checkMedia").hidden = !item.links.length;
    offset = 0;
    $("editor").showModal();
    $("editor").scrollTop = 0;
    if (item.links.length) runChecks();
  } catch(e) { $("job").textContent = e.message; }
}
async function runChecks() {
  const item = editing, btn = $("checkMedia");
  btn.disabled = true;
  btn.textContent = "در حال بررسی فایل‌های ذخیره‌شده…";
  try {
    const {checks,total} = await api("/api/health",{url:item.url,start:offset});
    if (item !== editing) return;
    for (const result of checks) {
      const row = document.createElement("div");
      row.className = result.ok ? "healthy" : "unconfirmed";
      row.textContent = (++offset).toLocaleString("fa-IR") + " · " + result.reason +
        (result.ok && result.length ? " · " + Math.round(result.length/1048576) + " MB" : "");
      $("checks").append(row);
    }
    btn.hidden = offset >= total;
  } catch (e) {if (item === editing) $("checks").textContent = e.message;}
  finally {
    if (item === editing) {
      btn.disabled = false;
      btn.textContent = "بررسی چهار لینک بعدی";
    }
  }
}
$("manual").onclick = () => openEditor("");
$("editCustom").onchange = () => { $("editLinks").readOnly = !$("editCustom").checked; };
$("editClose").onclick = () => $("editor").close();
$("checkMedia").onclick = runChecks;
$("editForm").onsubmit = async e => {
  e.preventDefault();
  $("editSave").disabled = true;
  try {
    const body = {url:editing.url,rev:editing.rev};
    for (const k of fields) {
      const el=field(k);
      body[k]=el.type==="checkbox" ? el.checked : el.value.trim();
    }
    if (body.custom) body.links = $("editLinks").value.split(/\r?\n/).filter(s=>s.trim()).map((line,i)=>{
      const [url,quality,language="",label,...extra] = line.split("|").map(s=>s.trim());
      if (extra.length || language.replace(/دوبله|چسبیده|\s/g,"")) throw Error("قالب ردیف " + (i+1) + " صحیح نیست");
      return {url,quality,label,dub:language.includes("دوبله"),hsub:language.includes("چسبیده")};
    });
    await api("/api/edit",body);
    $("editor").close();
    await Promise.all([loadStats(),loadItems()]);
    $("job").textContent = "ذخیره شد. برای نمایش عمومی، ساخت و انتشار را بزن.";
  } catch(err) { $("editMsg").textContent=err.message; }
  finally { $("editSave").disabled = false; }
};
$("appForm").onsubmit = async e => {
  e.preventDefault();
  try {
    await api("/api/release",{version:$("appVersion").value,href:$("appUrl").value.trim()});
    $("releaseMsg").textContent = "اطلاعات نسخه برای انتشار بعدی ذخیره شد.";
  } catch(err) { $("releaseMsg").textContent=err.message; }
};
