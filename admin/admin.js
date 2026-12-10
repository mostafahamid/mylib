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
    const built = s.built ? new Date(s.built).toLocaleString("fa-IR") : "—";
    $("stats").innerHTML = [
      card(s.titles != null ? s.titles.toLocaleString("fa-IR") : "—", "عنوان در سایت"),
      card(s.siteLinks != null ? s.siteLinks.toLocaleString("fa-IR") : "—", "لینک در سایت"),
      card(s.entries.toLocaleString("fa-IR"), "مطلب منبع"),
      card(s.links.toLocaleString("fa-IR"), "لینک دانلود"),
      card(s.dub.toLocaleString("fa-IR"), "دوبله"),
      card(s.hsub.toLocaleString("fa-IR"), "زیرنویس‌دار"),
      card(s.imdb.toLocaleString("fa-IR"), "با IMDb"),
      card(built, "آخرین ساخت"),
    ].join("");
    if (s.lastRun) {
      const t = s.lastRun.replace(/=+/g, "").replace(/\s+/g, " ").trim();
      $("job").textContent = "آخرین اجرای خودکار: " + t;
    }
  } catch (err) {
    $("stats").innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

// ---------- list ----------
function itemCard(it, fresh) {
  const tags = [];
  if (it.dub) tags.push('<span class="tag dub">دوبله</span>');
  if (it.hsub) tags.push('<span class="tag hsub">زیرنویس‌دار</span>');
  if (it.series) tags.push('<span class="tag">سریال</span>');
  if (it.year) tags.push('<span class="tag">' + esc(it.year) + "</span>");
  if (it.rating) tags.push('<span class="tag">⭐ ' + esc(it.rating) + "</span>");
  if (it.imdbUrl) tags.push(`<a class="tag im" href="${esc(it.imdbUrl)}" target="_blank" rel="noopener">IMDb</a>`);
  tags.push('<span class="tag">' + it.links + " لینک</span>");

  const poster = it.poster
    ? `<img src="${esc(it.poster)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph',textContent:'بدون عکس'}))">`
    : '<div class="ph">بدون عکس</div>';

  const dl = it.firstLink
    ? `<a class="dl" href="${esc(it.firstLink)}" target="_blank" rel="noopener">دانلود</a>`
    : "";
  const all = it.firstLink ? `<a href="${esc(it.source)}" target="_blank" rel="noopener">صفحهٔ منبع</a>` : "";

  return `<article class="card" data-url="${esc(it.url)}">
    ${poster}
    <div>
      <h3>${esc(it.title)}</h3>
      ${it.titleFa && it.titleFa !== it.title ? `<p class="fa">${esc(it.titleFa)}</p>` : ""}
      ${it.overview ? `<p class="overview">${esc(it.overview)}</p>` : ""}
      <div class="meta">${tags.join("")}</div>
      <div class="row">${dl}${all}
        ${fresh ? "" : '<button class="del" data-del="' + esc(it.url) + '">حذف</button>'}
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

// ---------- jobs ----------
function busy(text) {
  $("job").textContent = text;
  for (const id of ["searchNew", "build", "deploy"]) $(id).disabled = true;
}
function idle(text) {
  $("job").textContent = text || "";
  for (const id of ["searchNew", "build", "deploy"]) $(id).disabled = false;
}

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
