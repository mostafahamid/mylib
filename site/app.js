(() => {
  "use strict";

  const DETAIL_MODE = !!window.DETAIL_MODE;
  const IDX = window.LIB_INDEX || [];
  const META = window.LIB_META || { titles: 0, links: 0 };
  const LIB = window.LIB;
  const TYPES = LIB.TYPES;
  const POSTER = LIB.POSTER;
  const POSTER_DIRECT = LIB.POSTER_DIRECT;
  const BACKDROP = LIB.BACKDROP;
  const BACKDROP_DIRECT = LIB.BACKDROP_DIRECT;
  const PAGE_SIZE = 50;

  const fa = LIB.fa;
  const $ = (s) => document.querySelector(s);

  const list = $("#list");
  const empty = $("#empty");
  const stats = $("#stats");
  const qInput = $("#q");
  const clearBtn = $("#clear");
  const sheet = $("#sheet");
  const featuredBox = $("#featured");
  const homeRails = $("#homeRails");
  const resultsCount = $("#resultsCount");
  const FEATURED = (window.LIB_FEATURED || []).filter(it => IDX[it.i]?.[5]);

  // ---------- search normalization (shared, see lib.js) ----------
  const norm = LIB.norm;

  const NORM = new Array(IDX.length);
  for (let i = 0; i < IDX.length; i++) {
    NORM[i] = norm(IDX[i][0]) + (IDX[i][1] ? " " + IDX[i][1] : "");
  }

  const state = { q: "", type: -1, qf: 0, cat: -1, page: 1 };
  const extraFilters = ["year", "country", "score", "lang", "sort"];
  let view = [];
  let initialPage = 1;
  function urlState(mode) {
    if (DETAIL_MODE) return;
    if (mode === "read") {
      const up = new URLSearchParams(location.search);
      for (const k of extraFilters) state[k] = up.get(k) || "";
      if (up.has("q")) state.q = up.get("q") || "";
      if (qInput) { qInput.value = state.q; if (clearBtn) clearBtn.hidden = !state.q; }
      if (up.has("type")) state.type = Number(up.get("type"));
      if (up.has("qf")) state.qf = Number(up.get("qf"));
      if (up.has("cat")) state.cat = Number(up.get("cat"));
      if (up.has("page")) initialPage = Math.max(1, Number(up.get("page")) || 1);
      state.page = initialPage;
      return;
    }
    const u = new URL(location.href);
    ["q", "type", "qf", "cat", "page"].forEach((k) => u.searchParams.delete(k));
    for (const k of extraFilters) {
      if (state[k]) u.searchParams.set(k, state[k]); else u.searchParams.delete(k);
    }
    if (state.q) u.searchParams.set("q", state.q);
    if (state.type !== -1) u.searchParams.set("type", String(state.type));
    if (state.qf) u.searchParams.set("qf", String(state.qf));
    if (state.cat !== -1) u.searchParams.set("cat", String(state.cat));
    if (state.page > 1) u.searchParams.set("page", String(state.page));
    history.replaceState(null, "", u.toString());
  }
  urlState("read");

  // ---------- posters ----------
  function placeholderLabel(code) {
    const s = document.createElement("span");
    s.className = "ph-t";
    s.textContent = TYPES[code] || "سایر";
    return s;
  }

  function posterNode(path, typeCode, cls) {
    const box = document.createElement("div");
    box.className = cls;
    if (!path) {
      box.classList.add("ph");
      box.appendChild(placeholderLabel(typeCode));
      return box;
    }
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    let attempt = 0;
    img.addEventListener("error", () => {
      attempt++;
      if (attempt === 1) {
        img.src = LIB.posterDirect(path, 342);
        return;
      }
      img.remove();
      box.classList.add("ph");
      box.appendChild(placeholderLabel(typeCode));
    });
    img.addEventListener("load", () => box.classList.add("ready"));
    img.src = LIB.posterUrl(path, 342);
    box.appendChild(img);
    return box;
  }

  // ---------- type chips ----------
  const counts = new Array(TYPES.length).fill(0);
  for (const r of IDX) counts[r[2]] = (counts[r[2]] || 0) + 1;

  const chipsBox = $("#typeChips");
  if (chipsBox) {
    const chipAll = document.createElement("button");
    chipAll.className = "chip on";
    chipAll.innerHTML = `همه <small>${fa(IDX.length)}</small>`;
    chipAll.dataset.type = "-1";
    chipsBox.appendChild(chipAll);
    TYPES.forEach((label, code) => {
      if (!counts[code]) return;
      const b = document.createElement("button");
      b.className = "chip";
      b.innerHTML = `${label} <small>${fa(counts[code])}</small>`;
      b.dataset.type = String(code);
      chipsBox.appendChild(b);
    });

    chipsBox.addEventListener("click", (e) => {
      const b = e.target.closest(".chip");
      if (!b) return;
      state.type = Number(b.dataset.type);
      chipsBox.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", c === b));
      apply();
    });
    chipsBox.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", Number(c.dataset.type) === state.type));
    if (state.type === -1) {
      const all = chipsBox.querySelector('.chip[data-type="-1"]');
      if (all) all.classList.add("on");
    }
  }

  // ---------- filtering ----------
  function near(word, term) {
    if (/^\d+$/.test(term) || term.length < 4 || Math.abs(word.length - term.length) > 1) return false;
    let i = 0, j = 0, changed = false;
    while (i < word.length && j < term.length) {
      if (word[i] === term[j]) { i++; j++; continue; }
      if (changed) return false;
      changed = true;
      if (word.length >= term.length) i++;
      if (word.length <= term.length) j++;
    }
    return !changed || (i === word.length && j === term.length);
  }

  const countryNames = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["fa"], {type:"region"}) : null;
  const countryLabel = code => countryNames?.of(code) || code;
  const suggestions = $("#suggestions");
  const historyKey = "mylip-search";
  function searches() {
    try { return JSON.parse(localStorage.getItem(historyKey) || "[]"); } catch { return []; }
  }
  function rememberSearch() {
    const term = state.q.trim();
    if (term.length < 2) return;
    try { localStorage.setItem(historyKey, JSON.stringify([...new Set([term, ...searches()])].slice(0, 8))); } catch {}
  }
  function suggest() {
    if (!suggestions || document.activeElement !== qInput) return;
    suggestions.replaceChildren();
    const matches = state.q ? view.slice(0,5) : searches();
    for (const result of matches) {
      const button = document.createElement("button");
      button.textContent = state.q ? IDX[result][0] : result;
      button.onclick = () => {
        suggestions.hidden = true;
        if (typeof result === "number") goDetail(result);
        else { qInput.value = state.q = result; clearBtn.hidden = false; apply(); }
      };
      suggestions.append(button);
    }
    if (!state.q && matches.length) {
      const clearHistory = document.createElement("button");
      clearHistory.textContent = "پاک کردن تاریخچه";
      clearHistory.onclick = () => { localStorage.removeItem(historyKey); suggestions.hidden = true; };
      suggestions.append(clearHistory);
    }
    suggestions.hidden = !matches.length;
  }

  function filterRows() {
    const words = norm(state.q).split(" ").filter(Boolean);
    const saved = new Set(readDetailFavs());
    const candidates = [];
    for (let i = 0; i < IDX.length; i++) {
      const r = IDX[i];
      if (state.type === 6 && ![2,3].includes(r[2])) continue;
      if (state.type === 7 && !saved.has(i)) continue;
      if (state.type >= 0 && state.type < 6 && state.type !== r[2]) continue;
      if (state.qf && !(r[4] & state.qf)) continue;
      if (state.lang && !(r[4] & Number(state.lang))) continue;
      if (state.year && r[1] !== Number(state.year)) continue;
      if (state.score && r[8] < Number(state.score)) continue;
      if (state.country && !(r[11] || "").split(",").includes(state.country)) continue;
      if (state.cat >= 0) {
        const bit = state.cat < 27 ? state.cat : state.cat - 27;
        if (!(r[state.cat < 27 ? 9 : 10] & (1 << bit))) continue;
      }
      candidates.push(i);
    }
    let out = candidates.filter(i => words.every(t => NORM[i].includes(t)));
    if (!out.length && words.some(t => t.length >= 4)) {
      out = candidates.filter(i => words.every(t => NORM[i].includes(t) || NORM[i].split(" ").some(w => near(w,t))));
    }
    const rank = r => {
      if (!r[5]) return -1;
      if (state.sort === "rating") return r[8];
      if (state.sort === "popular") return (r[10] & 8 ? 12 : 0) + r[8];
      if (state.sort === "year") return r[1];
      return r[13] || 0;
    };
    return out.sort((i,j) => rank(IDX[j]) - rank(IDX[i]));
  }

  const TYPE_CLASS = ["movie", "series", "anime", "", "", ""];
  const QCHIPS = [
    [1, "4K", "q4k"],
    [2, "1080p", "q1080"],
    [4, "720p", "q720"],
    [8, "480p", "q480"],
    [16, "دوبله", "dub"],
  ];

  function cardFor(i) {
    const r = IDX[i];
    const el = document.createElement("button");
    el.className = "card";
    el.type = "button";
    el.dataset.i = String(i);
    el.setAttribute("aria-label", "مشاهدهٔ جزئیات " + r[0]);

    const poster = posterNode(r[7], r[2], "poster");
    const badge = document.createElement("span");
    badge.className = "badges";
    const best = QCHIPS.find(([bit]) => bit < 16 && (r[4] & bit));
    badge.textContent = !r[5] ? "بدون لینک" : [best?.[1], r[4] & 16 ? "دوبله" : ""].filter(Boolean).join(" · ");
    if (badge.textContent) poster.append(badge);
    el.appendChild(poster);

    if (r[8]) {
      const rate = document.createElement("span");
      rate.className = "rate";
      rate.textContent = "★ " + fa(r[8], 1);
      el.appendChild(rate);
    }

    const body = document.createElement("div");
    body.className = "body";

    const head = document.createElement("div");
    head.className = "ttl";
    head.textContent = r[0];
    body.appendChild(head);

    const row = document.createElement("div");
    row.className = "row";

    const t = document.createElement("span");
    t.className = "tag " + (TYPE_CLASS[r[2]] || "");
    t.textContent = TYPES[r[2]] || "سایر";
    row.appendChild(t);

    if (r[1]) {
      const y = document.createElement("span");
      y.className = "year";
      y.textContent = fa(r[1]);
      row.appendChild(y);
    }
    for (const [flag, label, cls] of QCHIPS) {
      if (r[4] & flag) {
        const s = document.createElement("span");
        s.className = "tag " + cls;
        s.textContent = label;
        row.appendChild(s);
      }
    }
    const c = document.createElement("span");
    c.className = "count";
    c.textContent = r[5] ? fa(r[5]) + " لینک" : "بدون لینک";
    row.appendChild(c);

    body.appendChild(row);
    el.appendChild(body);
    return el;
  }

  // ---------- paging ----------
  const pagerTop = $("#pagerTop");
  const pagerBottom = $("#pagerBottom");

  function pageCount() {
    return Math.max(1, Math.ceil(view.length / PAGE_SIZE));
  }

  function pagerButton(label, page, opts = {}) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pg" + (opts.current ? " on" : "") + (opts.arrow ? " arrow" : "");
    b.textContent = label;
    b.disabled = !!opts.disabled;
    if (!opts.disabled && !opts.current) b.addEventListener("click", () => goPage(page));
    return b;
  }

  function renderPager(box) {
    box.textContent = "";
    const pc = pageCount();
    if (pc <= 1) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.appendChild(pagerButton("‹ قبلی", state.page - 1, { disabled: state.page === 1, arrow: true }));

    const nums = [...new Set([1, pc, state.page - 1, state.page, state.page + 1])]
      .filter((n) => n >= 1 && n <= pc)
      .sort((a, b) => a - b);
    let prev = 0;
    for (const n of nums) {
      if (n - prev > 1) {
        const gap = document.createElement("span");
        gap.className = "pg gap";
        gap.textContent = "…";
        box.appendChild(gap);
      }
      box.appendChild(pagerButton(fa(n), n, { current: n === state.page }));
      prev = n;
    }

    box.appendChild(pagerButton("بعدی ›", state.page + 1, { disabled: state.page === pc, arrow: true }));
  }

  function updateStats() {
    const pc = pageCount();
    if (stats) stats.textContent = view.length === IDX.length
      ? `${fa(META.titles)} عنوان · ${fa(META.links)} نسخه` 
      : `${fa(view.length)} نتیجه از ${fa(META.titles)} عنوان`;
    if (resultsCount) {
      resultsCount.querySelector("strong").textContent = fa(view.length);
      resultsCount.querySelector("span").textContent = state.q || state.type !== -1 || state.cat !== -1 || state.qf
        ? "نتیجهٔ جستجو و فیلتر"
        : "عنوان در آرشیو";
    }
  }

  function renderPage() {
    list.textContent = "";
    const start = (state.page - 1) * PAGE_SIZE;
    const frag = document.createDocumentFragment();
    for (let k = start; k < Math.min(start + PAGE_SIZE, view.length); k++) {
      frag.appendChild(cardFor(view[k]));
    }
    list.appendChild(frag);
    if (pagerTop) renderPager(pagerTop);
    if (pagerBottom) renderPager(pagerBottom);
  }

  function goPage(n) {
    state.page = Math.min(Math.max(1, n), pageCount());
    renderPage();
    updateStats();
    urlState();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function apply() {
    view = filterRows();
    const active = state.q || state.cat !== -1 || state.type !== -1 || state.qf || extraFilters.some(k => state[k]);
    document.body.classList.toggle("browsing", !!active);
    const name = $("#catalogName");
    if (name) name.textContent = state.q ? "نتایج جستجو" : state.type === 6 ? "انیمه و انیمیشن" :
      state.type === 7 ? "ذخیره‌های من" : TYPES[state.type] || "جستجو در آرشیو";
    document.querySelectorAll(".main-nav a, .phone-nav a").forEach(a => {
      a.classList.toggle("active", Number(a.dataset.navType ?? -1) === state.type);
    });
    state.page = 1;
    empty.hidden = view.length !== 0;
    renderPage();
    updateStats();
    urlState();
    window.scrollTo({ top: 0 });
  }

  if (qInput) {
    const years = [...new Set(IDX.map(r => r[1]).filter(Boolean))].sort((a,b) => b-a);
    years.forEach(y => $("#year").add(new Option(String(y), y)));
    const codes = [...new Set(IDX.flatMap(r => (r[11] || "").split(",")).filter(c => /^[A-Z]{2}$/.test(c)))];
    codes.sort((a,b) => countryLabel(a).localeCompare(countryLabel(b),"fa"));
    codes.forEach(c => $("#country").add(new Option(countryLabel(c), c)));
    $("#country").hidden = !codes.length;
    for (const key of extraFilters) {
      const field = $("#" + key);
      field.value = state[key];
      field.onchange = () => { state[key] = field.value; apply(); };
    }
    $("#resetFilters").onclick = () => location.assign("index.html#catalog");
    qInput.addEventListener("focus", suggest);
    qInput.addEventListener("keydown", e => {
      if (e.key === "Escape") suggestions.hidden = true;
      if (e.key === "Enter") {
        clearTimeout(timer);
        state.q = qInput.value;
        apply();
        rememberSearch();
        suggestions.hidden = true;
        qInput.blur();
      }
    });
    document.addEventListener("click", e => { if (!e.target.closest(".search")) suggestions.hidden = true; });
    const release = META.release;
    if (release?.url?.startsWith("https://")) {
      const link = $("#androidLink");
      link.href = release.url;
      link.textContent = "دانلود اندروید · " + release.version;
      link.hidden = false;
    }
  }

  // ---------- search box ----------
  let timer = 0;
  if (qInput) qInput.addEventListener("input", () => {
    if (clearBtn) clearBtn.hidden = !qInput.value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.q = qInput.value;
      apply();
      suggest();
    }, 110);
  });
  if (clearBtn) clearBtn.addEventListener("click", () => {
    qInput.value = "";
    state.q = "";
    clearBtn.hidden = true;
    qInput.focus();
    apply();
  });
  const catSelect = $("#cat");
  if (catSelect) {
    for (const c of (META.categories || [])) {
      if (c.bit === -1) continue;
      const opt = document.createElement("option");
      opt.value = String(c.bit);
      opt.textContent = c.label;
      catSelect.appendChild(opt);
    }
    catSelect.value = String(state.cat);
    catSelect.addEventListener("change", (e) => { state.cat = Number(e.target.value); apply(); });
  }
  const qfSelect = $("#qf");
  if (qfSelect) {
    qfSelect.value = String(state.qf);
    qfSelect.addEventListener("change", (e) => { state.qf = Number(e.target.value); apply(); });
  }
  document.querySelectorAll("[data-nav-type]").forEach((nav) => {
    nav.addEventListener("click", (e) => {
      e.preventDefault();
      state.type = Number(nav.dataset.navType);
      qInput.value = state.q = "";
      clearBtn.hidden = true;
      state.cat = -1;
      state.qf = 0;
      catSelect.value = "-1";
      qfSelect.value = "0";
      for (const key of extraFilters) $("#" + key).value = state[key] = "";
      if (chipsBox) chipsBox.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", Number(c.dataset.type) === state.type));
      apply();
      const target = document.querySelector("#catalog");
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  // ---------- shards (shared loader in lib.js) ----------
  const loadShard = LIB.loadShard;

  // ---------- clipboard (shared in lib.js) ----------
  const copyText = LIB.copyText;

  let toastTimer = 0;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 1600);
  }

  // ---------- detail sheet ----------
  const dTitle = $("#dTitle");
  const dSub = $("#dSub");
  const dLinks = $("#dLinks");
  const dPoster = $("#dPoster");
  const dGenres = $("#dGenres");
  const dOverview = $("#dOverview");
  const detailPlay = $("#detailPlay");
  const detailSave = $("#detailSave");
  const detailShare = $("#detailShare");
  const detailHint = $("#detailHint");
  let current = null;

  // ---------- tabs ----------
  const dtabs = $("#dtabs");
  function setTab(name) {
    if (!dtabs) return;
    dtabs.querySelectorAll(".dtab").forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll(".dtab-panel").forEach((p) => p.classList.toggle("on", p.dataset.panel === name));
  }
  if (dtabs) {
    dtabs.addEventListener("click", (e) => {
      const b = e.target.closest(".dtab");
      if (b) setTab(b.dataset.tab);
    });
    setTab("about");
  }

  // ---------- version picker ----------
  const vmodal = $("#vmodal");
  const vTitle = $("#vTitle");
  const vFile = $("#vFile");
  const vPlay = $("#vPlay");
  const vDownload = $("#vDownload");
  const vCopy = $("#vCopy");
  let versionUrl = "";

  function versionTags(link, isDub) {
    const tags = [];
    if (link[1]) tags.push(link[1]);
    if (isDub || link[3]) tags.push("دوبله فارسی");
    if (link[2] === "soft") tags.push("سافت‌ساب");
    else if (link[2] === "hard") tags.push("هاردساب");
    else if (link[2] === "nosub") tags.push("بدون زیرنویس");
    return tags;
  }

  function openVersion(link, isDub) {
    if (!vmodal) return;
    versionUrl = link[0];
    const size = $("#sizeCheck");
    size.textContent = "بررسی حجم فایل";
    size.onclick = async () => {
      size.textContent = "در حال بررسی…";
      const bytes = await LIB.fileBytes(link[0]);
      if (versionUrl === link[0]) size.textContent = bytes ? LIB.sizeLabel(bytes) : "حجم نامشخص";
    };
    const tags = versionTags(link, isDub);
    vTitle.textContent = tags.length ? tags.join(" · ") : "نسخهٔ انتخابی";
    vFile.textContent = fileName(link[0]) || link[0];
    if (vPlay) {
      vPlay.onclick = () => {
        const title = (current ? IDX[current.i][0] : "") + (tags.length ? " · " + tags.join(" · ") : "");
        location.href = LIB.watchUrl(versionUrl, title, current ? current.i : null);
      };
    }
    if (vDownload) vDownload.href = versionUrl;
    if (vCopy) vCopy.onclick = () => copyText(versionUrl).then(() => toast("لینک کپی شد"));
    vmodal.hidden = false;
    document.body.classList.add("lock");
  }

  function closeVersion() {
    if (!vmodal || vmodal.hidden) return;
    vmodal.hidden = true;
    document.body.classList.remove("lock");
  }
  if (vmodal) {
    vmodal.addEventListener("click", (e) => {
      if (e.target.closest("[data-vclose]")) closeVersion();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeVersion();
    });
  }

  const readDetailFavs = LIB.favorites;
  function updateDetailSaveButton(i) {
    if (!detailSave) return;
    const saved = readDetailFavs().includes(i);
    detailSave.classList.toggle("saved", saved);
    detailSave.innerHTML = saved ? "<span>✓</span> ذخیره‌شده" : "<span>＋</span> افزودن به ذخیره‌ها";
  }
  function firstPlayableForRecord(rec) {
    let links = [];
    let dub = [];
    if (rec && Array.isArray(rec.s)) {
      const firstSeason = rec.s.find(([n]) => n > 0) || rec.s[0];
      links = firstSeason?.[1]?.[0]?.[1] || [];
    } else if (rec) {
      links = [...(rec.d || []), ...(rec.dub || []), ...(rec.alt ? [rec.alt] : [])];
      dub = rec.dub || [];
    }
    const groups = splitPlay(links, dub);
    return groups.dub[0] || groups.sub[0] || groups.other[0] || links[0] || null;
  }
  function setDetailActions(r, rec, i) {
    const first = firstPlayableForRecord(rec);
    const continueAt = LIB.history.read().find(x => x.i === i);
    const trailer = $("#trailer");
    if (trailer && rec.trailer?.startsWith("https://")) {
      trailer.hidden = false;
      trailer.href = rec.trailer;
    }
    const report = $("#report");
    if (report) report.href = "https://github.com/mostafahamid/mylib/issues/new?" + new URLSearchParams({
      title: "[گزارش پخش] " + r[0], body: location.href + "\nفصل و قسمت، کیفیت و شرح مشکل را وارد کنید."
    });
    const cast = $("#cast");
    if (cast && rec.cast?.length) {
      const h = document.createElement("h3");
      h.textContent = "بازیگران";
      const row = document.createElement("div");
      row.className = "rail-track";
      for (const [name, path] of rec.cast) {
        const person = document.createElement("div");
        person.className = "actor";
        if (path) person.append(posterNode(path, r[2], "portrait"));
        person.append(name);
        row.append(person);
      }
      cast.replaceChildren(h, row);
    }
    const similar = makeHomeRail("شبیه این عنوان", "", similarTitles(i));
    if (similar) $("#similar")?.replaceChildren(similar);
    const seasonsLink = $("#detailSeasonsLink");
    if (seasonsLink) seasonsLink.hidden = !(rec && Array.isArray(rec.s) && rec.s.length);
    if (detailPlay) {
      detailPlay.disabled = !first;
      detailPlay.innerHTML = first
        ? `<span>▶</span> ${rec && rec.s ? "تماشای اولین قسمت" : "تماشای فیلم"}`
        : "نسخهٔ قابل پخش موجود نیست";
      if (continueAt) detailPlay.textContent = "▶ ادامهٔ تماشا";
      detailPlay.onclick = () => {
        if (continueAt) {
          location.href = LIB.resumeUrl(continueAt);
          return;
        }
        if (!first) return;
        const label = [first[1] || "نسخهٔ انتخابی", first[2] === "soft" ? "softsub" : first[2] === "hard" ? "hardsub" : "", first[3] ? "دوبله" : ""].filter(Boolean).join(" · ");
        const season = rec.s?.find(([n]) => n > 0);
        const episode = season?.[1]?.[0]?.[0];
        location.href = LIB.watchUrl(first[0], r[0] + " · " + label, i) +
          (episode ? "&s=" + season[0] + "&e=" + episode : "");
      };
    }
    updateDetailSaveButton(i);
    if (detailHint) detailHint.textContent = rec && rec.s
      ? "برای شروع، تماشای اولین قسمت را انتخاب کن؛ فصل‌ها و کیفیت‌های دیگر پایین‌تر قرار دارند."
      : first ? "نسخه‌های موجود را در ادامه بر اساس دوبله، زیرنویس و کیفیت انتخاب کن."
      : "برای این عنوان هنوز نسخهٔ قابل پخش ثبت نشده است؛ اطلاعات و لینک‌های موجود را بررسی کن.";
    if (detailSave) detailSave.onclick = () => {
      const favs = readDetailFavs();
      const at = favs.indexOf(i);
      if (at >= 0) favs.splice(at, 1); else favs.push(i);
      LIB.saveFavorites(favs);
      updateDetailSaveButton(i);
      toast(at >= 0 ? "از ذخیره‌ها حذف شد" : "به ذخیره‌ها اضافه شد");
    };
    if (detailShare) detailShare.onclick = async () => {
      const shareData = { title: r[0] + " | MyLip", text: "مشاهدهٔ جزئیات " + r[0], url: location.href };
      try {
        if (navigator.share) await navigator.share(shareData);
        else { await copyText(location.href); toast("پیوند صفحه کپی شد"); }
      } catch (e) {
        if (e && e.name !== "AbortError") { await copyText(location.href); toast("پیوند صفحه کپی شد"); }
      }
    };
  }

  // ---------- in-page player ----------
  const isPlayable = LIB.isPlayable;
  const hasNative = () => !!(window.Android && typeof window.Android.playVideo === "function");
  const playNative = (u) => {
    try { if (vid) vid.pause(); } catch (_) {}
    if (hasNative()) window.Android.playVideo(String(u));
  };

  // build a link that tries to open the video in VLC
  function vlcHref(url) {
    try {
      const u = new URL(url);
      const ua = navigator.userAgent || "";
      if (/Android/i.test(ua)) {
        return "intent://" + u.host + u.pathname + u.search + u.hash +
          "#Intent;scheme=" + u.protocol.replace(":", "") +
          ";action=android.intent.action.VIEW;type=video/*;package=org.videolan.vlc;end";
      }
      return "vlc://" + url;
    } catch (_) {
      return url;
    }
  }

  const playerBox = $("#player");
  const vid = $("#vid");
  const pinfo = $("#pinfo");
  const vcontrols = $("#vcontrols");
  const vplay = $("#vplay");
  const vrew = $("#vrew");
  const vfwd = $("#vfwd");
  const vseek = $("#vseek");
  const vtime = $("#vtime");
  const vspeed = $("#vspeed");
  const vmute = $("#vmute");
  const vfull = $("#vfull");
  const ICON_EXPAND = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
  const ICON_COLLAPSE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>';

  let playQueue = [];
  let playIndex = 0;
  let queues = [];

  function startPlay() {
    if (!playQueue.length) return;
    playerBox.hidden = false;
    vid.src = playQueue[playIndex];
    vid.load();
    const pn = document.getElementById("pnative");
    if (pn) { pn.hidden = !hasNative(); if (hasNative()) pn.onclick = () => playNative(playQueue[playIndex]); }
    vspeed.value = "1";
    vid.playbackRate = 1;
    vid.muted = false;
    vmute.textContent = "🔊";
    showControls(false);
    const p = vid.play();
    if (p && p.catch) p.catch(() => {});
    playerBox.scrollIntoView({ block: "nearest" });
    playerBox.setAttribute("tabindex", "0");
  }

  function playInPage(list, index, label) {
    playQueue = list;
    playIndex = index || 0;
    if (label) pinfo.textContent = label;
    startPlay();
  }

  function stopPlayer() {
    try { vid.pause(); } catch (_) {}
    vid.removeAttribute("src");
    vid.load();
    const old = playerBox.querySelector(".vlc-guide");
    if (old) old.remove();
    playerBox.hidden = true;
    pinfo.textContent = "";
  }

  // ---------- custom player controls ----------
  let hideTimer = 0;
  function fmtTime(t) {
    t = Math.max(0, Math.floor(isFinite(t) ? t : 0));
    return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
  }
  function sync() {
    const dur = vid.duration || 0;
    const cur = vid.currentTime || 0;
    vseek.value = dur ? (cur / dur * 100) : 0;
    vtime.textContent = fmtTime(cur) + " / " + fmtTime(dur);
    vplay.textContent = vid.paused ? "▶" : "⏸";
  }
  function seekBy(sec) {
    if (!vid.duration) return;
    vid.currentTime = Math.max(0, Math.min(vid.duration, vid.currentTime + sec));
    sync();
  }
  function togglePlay() {
    if (vid.paused) { const p = vid.play(); if (p && p.catch) p.catch(() => {}); }
    else vid.pause();
  }
  function toggleMute() { vid.muted = !vid.muted; vmute.textContent = vid.muted ? "🔇" : "🔊"; }
  function isFs() {
    return playerBox.classList.contains("is-fullscreen");
  }
  function updateFullIcon() {
    vfull.innerHTML = isFs() ? ICON_COLLAPSE : ICON_EXPAND;
  }
  function updatePfullLabel() {
    const pfull = document.getElementById("pfull");
    if (pfull) pfull.textContent = isFs() ? "خروج تمام‌صفحه" : "تمام‌صفحه";
  }
  function enterPlayerFullscreen() {
    playerBox.classList.add("is-fullscreen");
    if (hasNative() && window.Android && typeof window.Android.setFullscreen === "function") {
      window.Android.setFullscreen(true);
    } else {
      const req = playerBox.requestFullscreen || playerBox.webkitRequestFullscreen;
      if (req) req.call(playerBox).catch(() => {});
    }
    updateFullIcon();
    updatePfullLabel();
    showControls();
  }
  function exitPlayerFullscreen() {
    playerBox.classList.remove("is-fullscreen");
    if (hasNative() && window.Android && typeof window.Android.setFullscreen === "function") {
      window.Android.setFullscreen(false);
    } else {
      const ex = document.exitFullscreen || document.webkitExitFullscreen;
      if ((document.fullscreenElement || document.webkitFullscreenElement) && ex) ex.call(document);
    }
    updateFullIcon();
    updatePfullLabel();
    showControls(false);
  }
  window.enterPlayerFullscreen = enterPlayerFullscreen;
  window.exitPlayerFullscreen = exitPlayerFullscreen;
  function toggleFull() {
    if (playerBox.classList.contains("is-fullscreen")) exitPlayerFullscreen();
    else enterPlayerFullscreen();
  }
  function showControls(autoHide = true) {
    vcontrols.classList.remove("hidden");
    clearTimeout(hideTimer);
    if (autoHide && !vid.paused) {
      const delay = isFs() ? 4000 : 3000;
      hideTimer = setTimeout(() => vcontrols.classList.add("hidden"), delay);
    }
  }
  vplay.addEventListener("click", togglePlay);
  vrew.addEventListener("click", () => seekBy(-10));
  vfwd.addEventListener("click", () => seekBy(10));
  vseek.addEventListener("input", () => { if (vid.duration) vid.currentTime = Number(vseek.value) / 100 * vid.duration; });
  vspeed.addEventListener("change", () => { vid.playbackRate = Number(vspeed.value) || 1; });
  vmute.addEventListener("click", toggleMute);
  function onFullscreenChange() {
    const fs = !!(document.fullscreenElement || document.webkitFullscreenElement);
    if (!hasNative()) {
      if (fs) playerBox.classList.add("is-fullscreen");
      else playerBox.classList.remove("is-fullscreen");
    }
    updateFullIcon();
    updatePfullLabel();
    if (fs) showControls();
    else showControls(false);
  }
  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("webkitfullscreenchange", onFullscreenChange);
  vfull.addEventListener("click", toggleFull);
  vid.addEventListener("timeupdate", sync);
  vid.addEventListener("loadedmetadata", sync);
  vid.addEventListener("durationchange", sync);
  vid.addEventListener("play", () => { sync(); showControls(); });
  vid.addEventListener("pause", () => { sync(); showControls(false); });
  playerBox.addEventListener("mousemove", () => showControls());
  playerBox.addEventListener("touchstart", () => showControls(), { passive: true });
  playerBox.addEventListener("dblclick", (e) => { e.preventDefault(); toggleFull(); });
  playerBox.addEventListener("keydown", (e) => {
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    else if (e.code === "ArrowRight") { e.preventDefault(); seekBy(10); }
    else if (e.code === "ArrowLeft") { e.preventDefault(); seekBy(-10); }
    else if (e.code === "KeyF") { e.preventDefault(); toggleFull(); }
  });

      $("#pclose").addEventListener("click", stopPlayer);
    const pfull = $("#pfull");
    if (pfull) pfull.addEventListener("click", () => { toggleFull(); updatePfullLabel(); });
  vid.addEventListener("error", () => {
    if (!vid.getAttribute("src")) return;
    // try the next quality before giving up
    if (playIndex + 1 < playQueue.length) {
      playIndex++;
      startPlay();
      return;
    }
    const src = vid.src || playQueue[playIndex] || "";
    pinfo.textContent = "پخش در مرورگر نشد. اگر VPN روشن است خاموشش کن؛ سرور فیلم درخواست‌های VPN را رد می‌کند.";
    if (hasNative() && src) { try { playNative(src); } catch (e) {} }
    // guide to VLC
    const meta = playerBox.querySelector(".pmeta");
    const old = meta.querySelector(".vlc-guide");
    if (old) old.remove();
    const wrap = document.createElement("div");
    wrap.className = "vlc-guide";
    const t = document.createElement("div");
    t.textContent = "یا فایل را در VLC باز کن:";
    wrap.appendChild(t);
    if (src) {
      const a = document.createElement("a");
      a.href = vlcHref(src);
      a.rel = "noopener";
      a.className = "btn ghost";
      a.textContent = "باز کردن در VLC";
      wrap.appendChild(a);
      const cb = document.createElement("button");
      cb.type = "button";
      cb.className = "btn ghost";
      cb.textContent = "کپی لینک";
      cb.addEventListener("click", () => copyText(src).then(() => toast("لینک کپی شد")));
      wrap.appendChild(cb);
    }
    meta.appendChild(wrap);
  });

  function playBtn([url, q, sub, dub]) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "qbtn play" + (dub ? " dub" : "");
    b.dataset.play = url;
    b.dataset.label = [q || "نامشخص", sub === "hard" ? "hardsub" : sub === "soft" ? "softsub" : "", dub ? "دوبله" : ""]
      .filter(Boolean)
      .join(" · ");
    b.textContent = "▶ " + (q || "نامشخص");
    if (dub) {
      const d = document.createElement("b");
      d.className = "db";
      d.textContent = "دوبله";
      b.appendChild(d);
    }
    return b;
  }

  // one play button per link, all sharing one retry queue
  function makePlayButtons(links) {
    const qi = queues.push(links.map((l) => l[0])) - 1;
    const box = document.createElement("div");
    box.className = "ep-q";
    links.forEach((l, i) => {
      const b = playBtn(l);
      b.dataset.q = String(qi);
      b.dataset.i = String(i);
      box.appendChild(b);
    });
    return box;
  }

  // dubbed versions and subtitled versions are kept apart so the user can
  // pick the right one for online playback.
  const splitPlay = LIB.splitPlay;

  function playGroup(label, links, cls) {
    const g = document.createElement("div");
    g.className = "play-grp" + (cls ? " " + cls : "");
    const h = document.createElement("span");
    h.className = "play-grp-h";
    h.textContent = label;
    g.appendChild(h);
    g.appendChild(makePlayButtons(links));
    return g;
  }

  function playSection(links, dubLinks) {
    const frag = document.createDocumentFragment();
    frag.appendChild(section("پخش آنلاین"));
    const playable = links.filter((l) => isPlayable(l[0]));
    if (!playable.length) {
      const note = document.createElement("div");
      note.className = "note";
      note.textContent = "برای این عنوان نسخهٔ قابل پخش در مرورگر نداریم (فایل MKV است). برای دیدن فیلم با زیرنویس، فایل را دانلود کن و با VLC باز کن.";
      frag.appendChild(note);
      const note2 = document.createElement("div");
      note2.className = "note";
      note2.textContent = "یا لینک را در VLC بچسبان: Media → Open Network Stream.";
      frag.appendChild(note2);
      if (links.length) {
        const wrap = document.createElement("div");
        wrap.style.marginTop = "8px";
        if (hasNative()) {
          const nb = document.createElement("button");
          nb.type = "button";
          nb.className = "btn ghost";
          nb.textContent = "پخش در برنامه";
          nb.addEventListener("click", () => playNative(links[0][0]));
          wrap.appendChild(nb);
        }
        const a = document.createElement("a");
        a.href = vlcHref(links[0][0]);
        a.rel = "noopener";
        a.className = "btn ghost";
        a.textContent = "باز کردن در VLC";
        wrap.appendChild(a);
        frag.appendChild(wrap);
      }
      return frag;
    }
    const g = splitPlay(links, dubLinks);
    if (g.dub.length) frag.appendChild(playGroup("دوبله", g.dub, "dub"));
    if (g.sub.length) frag.appendChild(playGroup("زیرنویس‌دار", g.sub, "sub"));
    if (g.other.length) frag.appendChild(playGroup("سایر", g.other, ""));
    return frag;
  }

  function fileName(u) {
    try {
      const p = decodeURIComponent(new URL(u).pathname);
      const last = p.split("/").filter(Boolean).pop() || "";
      return last.length > 46 ? last.slice(0, 44) + "…" : last;
    } catch (_) {
      return "";
    }
  }

  function linkRow([url, q, sub]) {
    const row = document.createElement("div");
    row.className = "link";

    const qb = document.createElement("span");
    qb.className = "q";
    qb.textContent = q || "نامشخص";
    row.appendChild(qb);

    const meta = document.createElement("div");
    meta.className = "meta";
      const tail = document.createElement("div");
      tail.className = "tail";
      tail.textContent = fileName(url);
      meta.appendChild(tail);

          if (sub) {
      const b = document.createElement("span");
      b.className = "sub " + (sub === "hard" ? "hard" : sub === "nosub" ? "nosub" : "soft");
      b.textContent = sub === "hard" ? "هاردساب" : sub === "nosub" ? "بدون زیرنویس" : "سافت‌ساب";
      meta.appendChild(b);
    }
    row.appendChild(meta);

    const acts = document.createElement("div");
    acts.className = "acts";
    const open = document.createElement("a");
    open.className = "btn";
    open.href = url;
    open.target = "_blank";
    open.rel = "noopener";
    open.textContent = "دانلود";
    const copy = document.createElement("button");
    copy.className = "btn copy";
    copy.textContent = "کپی";
    copy.dataset.url = url;
    acts.appendChild(open);
    acts.appendChild(copy);
    row.appendChild(acts);

    return row;
  }

  function section(title) {
    const h = document.createElement("div");
    h.className = "sec-h";
    h.textContent = title;
    return h;
  }

  const SUB_LABEL = { soft: "softsub", hard: "hardsub", nosub: "بدون زیرنویس" };

  function subSummary(links) {
    const kinds = new Set(links.map((l) => l[2]).filter((k) => k && k !== "nosub"));
    if (!kinds.size) return "زیرنویس: نامشخص";
    if (kinds.size === 2) return "زیرنویس: softsub / hardsub";
    return "زیرنویس: " + SUB_LABEL[[...kinds][0]];
  }

  function epHref(url, season, ep) {
    let href = LIB.watchUrl(url, current ? IDX[current.i][0] : "", current ? current.i : null);
    if (season) href += "&s=" + encodeURIComponent(season);
    if (ep) href += "&e=" + encodeURIComponent(ep);
    return href;
  }

  function renderSeasons(rec) {
    const frag = document.createDocumentFragment();
    const all = [];
    let firstSeason = true;

    let playableCount = 0;
    for (const [, eps] of rec.s) for (const [, ls] of eps) playableCount += ls.filter((l) => isPlayable(l[0])).length;
    if (!playableCount) {
      frag.appendChild(section("پخش آنلاین"));
      const note = document.createElement("div");
      note.className = "note";
      note.textContent = "قسمت‌های این سریال نسخهٔ قابل پخش در مرورگر ندارند (فایل MKV). برای دیدن با زیرنویس، فایل را دانلود کن و با VLC باز کن.";
      frag.appendChild(note);
    }

    for (const [season, eps] of rec.s) {
      const det = document.createElement("details");
      det.className = "acc-season";
      if (firstSeason) { det.open = true; firstSeason = false; }

      const seasonLinks = [];
      for (const [, ls] of eps) for (const l of ls) seasonLinks.push(l);
      const qualities = [];
      for (const l of seasonLinks) if (l[1] && !qualities.includes(l[1])) qualities.push(l[1]);
      const hasDub = seasonLinks.some((l) => l[3]);
      const subKinds = [...new Set(seasonLinks.map((l) => l[2]).filter((k) => k && k !== "nosub"))];
      const complete = eps.every(([, ls]) => ls && ls.length);

      const sum = document.createElement("summary");
      const head = document.createElement("span");
      head.className = "acc-head";
      const st = document.createElement("span");
      st.className = "acc-title";
      st.textContent = season === 0 ? "لینک بدون شمارهٔ قسمت" : `فصل ${fa(season)}`;
      const badge = document.createElement("span");
      badge.className = "acc-badge " + (complete ? "ok" : "soon");
      badge.textContent = complete ? "موجود" : "در حال تکمیل";
      head.append(st, badge);

      const tail = document.createElement("span");
      tail.className = "acc-tail";
      const sc = document.createElement("span");
      sc.className = "acc-count";
      sc.textContent = `${fa(eps.length)} قسمت`;
      tail.appendChild(sc);
      if (current) {
        const epPage = document.createElement("a");
        epPage.className = "season-open";
        epPage.href = "episodes.html?i=" + current.i + "&s=" + season;
        epPage.textContent = "صفحهٔ قسمت‌ها";
        epPage.addEventListener("click", (e) => e.stopPropagation());
        tail.appendChild(epPage);
      }
      const chev = document.createElement("span");
      chev.className = "acc-chev";
      chev.setAttribute("aria-hidden", "true");
      tail.appendChild(chev);
      sum.append(head, tail);
      det.appendChild(sum);

      const body = document.createElement("div");
      body.className = "acc-body";
      const info = document.createElement("div");
      info.className = "acc-info";
      const pill = (label, value) => {
        const p = document.createElement("span");
        p.className = "acc-pill";
        const b = document.createElement("b");
        b.textContent = label;
        p.append(b, document.createTextNode(" " + value));
        info.appendChild(p);
      };
      pill("کیفیت", qualities.length ? qualities.join(" / ") : "نامشخص");
      pill("تعداد قسمت", fa(eps.length));
      pill("زبان", hasDub ? "دوبله فارسی" : subKinds.length ? "زیرنویس فارسی" : "نامشخص");
      body.appendChild(info);

      const grid = document.createElement("div");
      grid.className = "acc-grid";
      for (const [ep, links] of eps) {
        for (const l of links) all.push(l[0]);
        const cell = document.createElement("div");
        cell.className = "acc-ep";
        const num = document.createElement("span");
        num.className = "acc-ep-n";
        num.textContent = ep ? `قسمت ${fa(ep)}` : "بدون شماره";
        cell.appendChild(num);
        if (season && ep) cell.appendChild(LIB.seenButton(current.i, season, ep));

        if (!links.length) {
          cell.classList.add("locked");
          const lock = document.createElement("span");
          lock.className = "acc-lock";
          lock.textContent = "🔒 قفل";
          cell.appendChild(lock);
        } else {
          const playable = links.filter((l) => isPlayable(l[0]));
          const q = document.createElement("span");
          q.className = "acc-ep-q";
          q.textContent = links[0][1] || "دانلود";
          cell.appendChild(q);

          const acts = document.createElement("div");
          acts.className = "acc-ep-acts";
          let playBtn = null;
          if (playable.length) {
            const pa = document.createElement("a");
            pa.className = "acc-act play";
            pa.textContent = "▶";
            acts.appendChild(pa);
            playBtn = pa;
          } else if (hasNative()) {
            const nb = document.createElement("button");
            nb.type = "button";
            nb.className = "acc-act play";
            nb.textContent = "▶";
            nb.title = "پخش در برنامه";
            acts.appendChild(nb);
            playBtn = nb;
          }
          const dl = document.createElement("a");
          dl.className = "acc-act dl";
          dl.target = "_blank";
          dl.rel = "noopener";
          dl.textContent = "⤓";
          acts.appendChild(dl);

          const applyVersion = (l) => {
            q.textContent = l[1] || "دانلود";
            dl.href = l[0];
            dl.title = "دانلود قسمت " + (ep || "") + (l[1] ? " · " + l[1] : "");
            if (!playBtn) return;
            if (playBtn.tagName === "A") {
              if (isPlayable(l[0])) {
                playBtn.href = epHref(l[0], season, ep);
                playBtn.title = "پخش" + (l[1] ? " · " + l[1] : "");
                playBtn.classList.remove("off");
              } else {
                playBtn.removeAttribute("href");
                playBtn.classList.add("off");
                playBtn.title = "این نسخه در مرورگر پخش نمی‌شود؛ دانلودش کن";
              }
            } else {
              playBtn.onclick = () => playNative(l[0]);
              playBtn.title = "پخش در برنامه";
            }
          };
          applyVersion(links[0]);
          cell.appendChild(acts);

          if (links.length > 1) {
            const ver = document.createElement("select");
            ver.className = "ep-version";
            ver.setAttribute("aria-label", "انتخاب کیفیت و نسخه");
            links.forEach((v, k) => {
              const label = [v[1] || "نسخهٔ " + fa(k + 1), v[3] ? "دوبله" : "", v[2] === "hard" ? "چسبیده" : "", v[2] === "soft" ? "زیرنویس" : ""].filter(Boolean).join(" · ");
              ver.add(new Option(label, k));
            });
            ver.onchange = () => applyVersion(links[Number(ver.value)]);
            cell.appendChild(ver);
          }
        }
        grid.appendChild(cell);
      }
      body.appendChild(grid);
      det.appendChild(body);
      frag.appendChild(det);
    }

    current.links = all;
    dLinks.textContent = "";
    dLinks.appendChild(frag);
    dLinks.scrollTop = 0;
  }

  function renderMeta(r, rec) {
    if (rec && rec.s) {
      const seasons = rec.s.filter(([n]) => n > 0).length;
      let eps = 0;
      for (const [, list] of rec.s) eps += list.filter(([e]) => e > 0).length;
      dSub.textContent = [TYPES[r[2]], r[1] ? fa(r[1]) : "", seasons ? `${fa(seasons)} فصل` : "", eps ? `${fa(eps)} قسمت` : "", rec.n || ""]
        .filter(Boolean)
        .join(" · ");
    } else if (rec && rec.n && rec.n !== r[0]) {
      dSub.textContent = [TYPES[r[2]], r[1] ? fa(r[1]) : "", fa(r[5]) + " لینک", rec.n]
        .filter(Boolean)
        .join(" · ");
    }
    dPoster.textContent = "";
    dPoster.appendChild(posterNode(r[7], r[2], "dposter-in"));

    dGenres.textContent = "";
    for (const g of (rec && rec.g) || []) {
      const s = document.createElement("span");
      s.className = "gchip";
      s.textContent = g;
      dGenres.appendChild(s);
    }
    if (r[8]) {
      const rating = document.createElement("span");
      rating.className = "gchip imdb-chip";
      rating.textContent = "★ TMDB " + fa(r[8], 1);
      dGenres.appendChild(rating);
    }

    const all = [...((rec && rec.d) || []), ...((rec && rec.dub) || []), ...(rec && rec.alt ? [rec.alt] : [])];
    const summary = subSummary(all);
    if (summary) {
      const s = document.createElement("span");
      s.className = "gchip subchip";
      s.textContent = summary;
      dGenres.appendChild(s);
    }

    dOverview.hidden = false;
    dOverview.textContent = (rec && rec.ov) || "برای این عنوان خلاصه‌ای ثبت نشده است.";

    for (const value of [rec.status, rec.next && "قسمت بعد · " + rec.next,
        r[11]?.split(",").filter(Boolean).map(countryLabel).join("، ")]) {
      if (!value) continue;
      const chip = document.createElement("span");
      chip.className = "gchip";
      chip.textContent = value;
      dGenres.append(chip);
    }
    if (rec && rec.ad) {
      const adChip = document.createElement("span");
      adChip.className = "gchip";
      adChip.textContent = "پخش: " + rec.ad;
      dGenres.appendChild(adChip);
    }

    // most entries have no persian summary; say so instead of mixing silently
    if (rec && rec.ov && !/[\u0600-\u06FF]/.test(rec.ov)) {
      const tag = document.createElement("span");
      tag.className = "gchip dim";
      tag.textContent = "خلاصه به انگلیسی";
      dGenres.appendChild(tag);
    }
  }

  function renderSpecs(r, rec) {
    const box = $("#dSpecs");
    if (!box) return;
    box.textContent = "";
    const add = (label, value) => {
      if (!value) return;
      const row = document.createElement("div");
      row.className = "dspec";
      const k = document.createElement("span");
      k.textContent = label;
      const v = document.createElement("b");
      v.textContent = value;
      v.dir = "auto";
      row.append(k, v);
      box.appendChild(row);
    };
    add("نوع", TYPES[r[2]]);
    add("سال", r[1] ? fa(r[1]) : "");
    add("امتیاز TMDB", r[8] ? fa(r[8], 1) : "");
    add("ژانر", rec && rec.g && rec.g.length ? rec.g.join("، ") : "");
    add("نام اصلی", rec && rec.n && rec.n !== r[0] ? rec.n : "");
    add("روز پخش", rec && rec.ad ? rec.ad : "");
    if (rec && Array.isArray(rec.s)) {
      let eps = 0;
      for (const [, list] of rec.s) eps += list.length;
      add("فصل", fa(rec.s.filter(([n]) => n > 0).length));
      add("قسمت", fa(eps));
    } else {
      add("تعداد نسخه", r[5] ? fa(r[5]) : "");
    }
    if (!box.children.length) {
      box.innerHTML = '<div class="note">برای این عنوان مشخصات بیشتری ثبت نشده است.</div>';
    }
  }

  function versionCard(link, isDub) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "vcard";
    const tags = versionTags(link, isDub);
    const q = document.createElement("span");
    q.className = "vcard-q";
    q.textContent = link[1] || "نامشخص";
    const tag = document.createElement("span");
    tag.className = "vcard-tag" + (isDub || link[3] ? " dub" : "");
    tag.textContent = isDub || link[3] ? "دوبله فارسی" : link[2] === "soft" ? "سافت‌ساب" : link[2] === "hard" ? "هاردساب" : link[2] === "nosub" ? "بدون زیرنویس" : "زیرنویس نامشخص";
    const f = document.createElement("span");
    f.className = "vcard-file";
    f.dir = "auto";
    f.textContent = fileName(link[0]) || link[0];
    const go = document.createElement("span");
    go.className = "vcard-go";
    go.textContent = tags.length ? "انتخاب نسخه ›" : "انتخاب ›";
    card.append(q, tag, f, go);
    card.addEventListener("click", () => openVersion(link, isDub));
    return card;
  }

  async function openDetail(i) {
    const r = IDX[i];
    current = { i, links: [] };
    sheet.hidden = false;
    if (!DETAIL_MODE) document.body.classList.add("lock");
    stopPlayer();
    queues = [];
    dTitle.textContent = r[0];
    document.title = r[0] + " | MyLip";
    dSub.textContent = [TYPES[r[2]], r[1] ? fa(r[1]) : "", fa(r[5]) + " نسخه"].filter(Boolean).join(" · ");
    dLinks.innerHTML = '<div class="ld">در حال بارگذاری…</div>';
    dPoster.textContent = "";
    dGenres.textContent = "";
    dOverview.hidden = true;

    let shard;
    try {
      shard = await loadShard(r[6]);
    } catch (e) {
      dLinks.innerHTML = '<div class="ld">بارگذاری لینک‌ها ناموفق بود.</div>';
      return;
    }
    if (!current || current.i !== i) return;

    const rec = shard.recs[i - shard.start] || {};
    renderMeta(r, rec);
    renderSpecs(r, rec);
    setDetailActions(r, rec, i);

    if (rec.s) {
      renderSeasons(rec);
      return;
    }

    const main = rec.d || [];
    const dub = rec.dub || [];
    const alt = rec.alt || null;
    current.links = [...main, ...dub, ...(alt ? [alt] : [])].map((l) => l[0]);

    if (!main.length && !dub.length && !alt) {
      dLinks.innerHTML = '<div class="ld">برای این عنوان لینک دانلودی ثبت نشده است.</div>';
      return;
    }

    const rows = main.filter(l => !dub.some(d => d[0] === l[0])).map((l) => ({ l, dub: false }));
    for (const l of dub) rows.push({ l, dub: true });
    if (alt) rows.push({ l: alt, dub: false });
    rows.sort((a, b) => (b.dub ? 1 : 0) - (a.dub ? 1 : 0));

    const frag = document.createDocumentFragment();
    frag.appendChild(section("نسخه‌های موجود"));
    const grid = document.createElement("div");
    grid.className = "vgrid";
    rows.forEach((row) => grid.appendChild(versionCard(row.l, row.dub)));
    frag.appendChild(grid);
    const hint = document.createElement("p");
    hint.className = "vhint";
    hint.textContent = "روی هر نسخه بزن تا پخش در پلیر، دانلود یا کپی لینک را انتخاب کنی.";
    frag.appendChild(hint);

    dLinks.textContent = "";
    dLinks.appendChild(frag);
    dLinks.scrollTop = 0;
  }

  function closeSheet() {
    current = null;
    stopPlayer();
    if (DETAIL_MODE) {
      let sameSiteReferrer = false;
      try { sameSiteReferrer = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch (_) {}
      if (sameSiteReferrer) history.back(); else location.href = "index.html";
      return;
    }
    sheet.hidden = true;
    document.body.classList.remove("lock");
  }

  function goDetail(i) {
    rememberSearch();
    location.href = "details.html?i=" + i + "&id=" + encodeURIComponent(LIB.titleKey(i));
  }

  list.addEventListener("click", (e) => {
    const card = e.target.closest(".card");
    if (card) goDetail(Number(card.dataset.i));
  });

  dLinks.addEventListener("click", (e) => {
    const play = e.target.closest("button.play");
    if (play) {
      const url = play.dataset.play || "";
      const label = play.dataset.label || "";
      const i = (typeof current !== "undefined" && current && current.i != null)
        ? current.i
        : new URLSearchParams(location.search).get("i");
      let href = "watch.html?u=" + encodeURIComponent(url) + "&title=" + encodeURIComponent(label);
      if (i != null && i !== "") href += "&i=" + encodeURIComponent(i);
      if (hasNative()) location.href = href;
      else window.open(href, "_blank", "noopener");
      return;
    }
    const qcp = e.target.closest("button.qcp");
    if (qcp) {
      copyText(qcp.dataset.u).then(() => toast("لینک کپی شد"));
      return;
    }
    const b = e.target.closest("button.copy");
    if (!b) return;
    copyText(b.dataset.url).then(() => toast("لینک کپی شد"));
  });

  sheet.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) closeSheet();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !sheet.hidden) closeSheet();
  });

  // ---------- curated home rails ----------
  function makeHomeRail(title, subtitle, ids) {
    if (!ids.length) return null;
    const section = document.createElement("section");
    section.className = "home-rail";
    const head = document.createElement("div");
    head.className = "rail-heading";
    const copy = document.createElement("div");
    const h = document.createElement("h2");
    h.textContent = title;
    const p = document.createElement("p");
    p.textContent = subtitle || "";
    copy.append(h);
    if (subtitle) copy.append(p);
    head.appendChild(copy);
    const scroller = document.createElement("div");
    scroller.className = "rail-track";
    ids.forEach((i) => {
      const card = cardFor(i);
      card.classList.add("rail-card");
      card.addEventListener("click", () => goDetail(i));
      scroller.appendChild(card);
    });
    section.append(head, scroller);
    return section;
  }
  function makeResumeRail() {
    const hist = LIB.history.read().filter((x) => x.i != null && IDX[x.i]);
    if (!hist.length || !homeRails) return null;
    const section = document.createElement("section");
    section.className = "home-rail resume-rail";
    const head = document.createElement("div");
    head.className = "rail-heading";
    const copy = document.createElement("div");
    const h = document.createElement("h2");
    h.textContent = "ادامهٔ تماشا";
    const p = document.createElement("p");
    p.textContent = "از همان‌جایی که رها کردی";
    copy.append(h, p);
    head.appendChild(copy);
    const scroller = document.createElement("div");
    scroller.className = "rail-track";
    hist.slice(0, 12).forEach((entry) => {
      const card = cardFor(entry.i);
      card.classList.add("rail-card", "resume-card");
      const poster = card.querySelector(".poster") || card;
      const tag = document.createElement("span");
      tag.className = "resume-tag";
      tag.textContent = "ادامه";
      poster.appendChild(tag);
      const pct = entry.dur > 0 ? Math.max(2, Math.min(100, Math.round((entry.at / entry.dur) * 100))) : 0;
      if (pct) {
        const bar = document.createElement("div");
        bar.className = "resume-bar";
        const fill = document.createElement("i");
        fill.style.width = pct + "%";
        bar.appendChild(fill);
        poster.appendChild(bar);
      }
      card.addEventListener("click", () => {
        let href = LIB.watchUrl(entry.u, entry.t || IDX[entry.i][0], entry.i);
        if (entry.s) href += "&s=" + encodeURIComponent(entry.s);
        if (entry.e) href += "&e=" + encodeURIComponent(entry.e);
        if (entry.at > 0) href += "&at=" + Math.floor(entry.at);
        location.href = href;
      });
      scroller.appendChild(card);
    });
    section.append(head, scroller);
    return section;
  }

  function renderHomeRails() {
    if (!homeRails) return;
    homeRails.textContent = "";
    const available = IDX.map((_,i) => i).filter(i => IDX[i][5] > 0);
    const take = test => available.filter(i => test(IDX[i])).slice(0,18);
    const recent = available.filter(i => IDX[i][13]).sort((a,b) => IDX[b][13] - IDX[a][13]);
    const seed = LIB.history.read().find(x => IDX[x.i])?.i ?? readDetailFavs()[0];
    const rails = [
      makeResumeRail(),
      makeHomeRail("پیشنهاد برای تو", "", similarTitles(seed)),
      makeHomeRail("محبوب این هفته", "", take(r => r[10] & 8)),
      makeHomeRail("تازه اضافه‌شده", "", recent.slice(0,18)),
      makeHomeRail("قسمت‌های تازه", "", recent.filter(i => IDX[i][14] > 0).slice(0,18)),
      makeHomeRail("انیمه", "", take(r => r[2] === 2)),
      makeHomeRail("انیمیشن", "", take(r => r[2] === 3)),
      makeHomeRail("دوبلهٔ فارسی", "", take(r => r[2] === 0 && r[4] & 16)),
      makeHomeRail("سریال‌ها", "", take(r => r[2] === 1)),
      makeHomeRail("امتیاز بالای ۸", "", take(r => r[8] > 8)),
      makeHomeRail("کالکشن‌ها", "", take(r => r[2] === 4))
    ];
    homeRails.replaceChildren(...rails.filter(Boolean));
  }

  function similarTitles(i) {
    const row = IDX[i];
    if (!row) return [];
    return IDX.map((r,j) => ({j, common: (r[9] & row[9]).toString(2).split("1").length - 1}))
      .filter(x => x.j !== i && x.common && IDX[x.j][5] && IDX[x.j][2] === row[2])
      .sort((a,b) => b.common - a.common || IDX[b.j][8] - IDX[a.j][8]).slice(0,12).map(x => x.j);
  }

  // ---------- featured series carousel ----------
  let featIndex = 0;
  let featTimer = 0;
  function backdropUrl(p) { return p ? (BACKDROP + p) : ""; }
  function renderFeatured() {
    if (!FEATURED.length) { featuredBox.hidden = true; return; }
    featuredBox.hidden = false;
    featuredBox.textContent = "";
    const item = FEATURED[featIndex % FEATURED.length];

    const bd = document.createElement("div");
    bd.className = "feat-backdrop";
    const bu = LIB.posterDirect(item.b || item.p, 1280);
    if (bu) bd.style.backgroundImage = `url("${bu}")`;
    featuredBox.appendChild(bd);

    const content = document.createElement("div");
    content.className = "feat-content";

    const info = document.createElement("div");
    info.className = "feat-info";

    const label = document.createElement("div");
    label.className = "feat-label";
    const line = document.createElement("span");
    line.className = "feat-label-line";
    label.appendChild(line);
    label.appendChild(document.createTextNode("فیلم منتخب"));
    info.appendChild(label);

    const hEn = document.createElement("h2");
    hEn.className = "feat-title-en";
    hEn.textContent = item.en || item.t;
    info.appendChild(hEn);

    if (item.fa && item.fa !== (item.en || item.t)) {
      const faT = document.createElement("div");
      faT.className = "feat-title-fa";
      faT.textContent = item.fa;
      info.appendChild(faT);
    }

    const meta = document.createElement("div");
    meta.className = "feat-meta";
    if (item.y) { const y = document.createElement("span"); y.textContent = fa(item.y); meta.appendChild(y); }
    if (item.r) { const imdb = document.createElement("span"); imdb.className = "imdb"; imdb.textContent = "TMDB " + fa(item.r, 1); meta.appendChild(imdb); }
    if (item.g && item.g.length) { const g = document.createElement("span"); g.className = "genre"; g.textContent = item.g.slice(0, 3).join("، "); meta.appendChild(g); }
    if (item.ad) { const ad = document.createElement("span"); ad.textContent = "پخش: " + item.ad; meta.appendChild(ad); }
    info.appendChild(meta);

    const ov = document.createElement("p");
    ov.className = "feat-overview";
    ov.textContent = item.ov || "";
    info.appendChild(ov);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "feat-btn";
    btn.innerHTML = 'جزئیات و تماشا <span class="feat-arrow">←</span>';
    btn.addEventListener("click", () => goDetail(item.i));
    const actions = document.createElement("div");
    actions.className = "hero-actions";
    const play = document.createElement("button");
    play.className = "feat-btn";
    play.textContent = "▶  پخش";
    play.onclick = async () => {
      play.disabled = true;
      try {
        const data = await loadShard(IDX[item.i][6]);
        const link = firstPlayableForRecord(data.recs[item.i - data.start]);
        if (link && isPlayable(link[0])) location.href = LIB.watchUrl(link[0], item.fa, item.i);
        else goDetail(item.i);
      } catch { goDetail(item.i); }
      finally { play.disabled = false; }
    };
    btn.textContent = "جزئیات";
    actions.append(play, btn);
    info.append(actions);

    content.appendChild(info);

    const wrap = document.createElement("div");
    wrap.className = "feat-carousel-wrap";
    const carousel = document.createElement("div");
    carousel.className = "feat-carousel";
    const activeIndex = featIndex % FEATURED.length;
    let activeCard = null;
    FEATURED.forEach((it, k) => {
      const card = document.createElement("div");
      card.className = "feat-card" + (k === activeIndex ? " active" : "");
      if (k === activeIndex) activeCard = card;
      card.addEventListener("click", () => {
        featIndex = k;
        renderFeatured();
        clearInterval(featTimer);
        featTimer = setInterval(() => { featIndex = (featIndex + 1) % FEATURED.length; renderFeatured(); }, 6000);
      });
      card.appendChild(posterNode(it.p, 1, ""));
      if (it.r) {
        const rate = document.createElement("span");
        rate.className = "fc-rate";
        rate.textContent = "★ " + fa(it.r, 1);
        card.appendChild(rate);
      }
      const mc = document.createElement("div");
      mc.className = "fc-meta";
      mc.textContent = [it.en || it.t, it.y ? fa(it.y) : ""].filter(Boolean).join(" · ");
      card.appendChild(mc);
      carousel.appendChild(card);
    });
    wrap.appendChild(carousel);

    const nav = document.createElement("div");
    nav.className = "feat-nav";
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "feat-nav-btn";
    prevBtn.textContent = "‹";
    prevBtn.addEventListener("click", () => {
      featIndex = (featIndex - 1 + FEATURED.length) % FEATURED.length;
      renderFeatured();
      clearInterval(featTimer);
      featTimer = setInterval(() => { featIndex = (featIndex + 1) % FEATURED.length; renderFeatured(); }, 6000);
    });
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "feat-nav-btn";
    nextBtn.textContent = "›";
    nextBtn.addEventListener("click", () => {
      featIndex = (featIndex + 1) % FEATURED.length;
      renderFeatured();
      clearInterval(featTimer);
      featTimer = setInterval(() => { featIndex = (featIndex + 1) % FEATURED.length; renderFeatured(); }, 6000);
    });
    nav.appendChild(prevBtn);
    nav.appendChild(nextBtn);
    wrap.appendChild(nav);

    content.appendChild(wrap);

    featuredBox.appendChild(content);

    const dots = document.createElement("div");
    dots.className = "feat-dots";
    FEATURED.forEach((_, k) => {
      const d = document.createElement("button");
      d.type = "button";
      d.className = "feat-dot" + (k === featIndex % FEATURED.length ? " on" : "");
      d.addEventListener("click", () => {
        featIndex = k;
        renderFeatured();
        clearInterval(featTimer);
        featTimer = setInterval(() => { featIndex = (featIndex + 1) % FEATURED.length; renderFeatured(); }, 6000);
      });
      dots.appendChild(d);
    });
    featuredBox.appendChild(dots);

    if (activeCard) {
      const track = carousel.getBoundingClientRect();
      const box = activeCard.getBoundingClientRect();
      carousel.scrollLeft += (box.left - track.left) - (carousel.clientWidth - box.width) / 2;
    }
  }
  if (DETAIL_MODE) {
    featuredBox.hidden = true;
    const params = new URLSearchParams(location.search);
    const i = params.has("id") ? IDX.findIndex((r,k) => LIB.titleKey(k) === params.get("id")) : Number(params.get("i"));
    if (!isNaN(i) && i >= 0 && i < IDX.length) openDetail(i);
    else {
      dTitle.textContent = "عنوان پیدا نشد";
      dSub.textContent = "پیوند ممکن است ناقص یا قدیمی باشد.";
      dLinks.innerHTML = '<div class="ld">این عنوان در آرشیو موجود نیست. <a href="index.html">بازگشت به کتابخانه</a></div>';
      if (detailPlay) detailPlay.disabled = true;
    }
  } else {
    renderHomeRails();
    if (FEATURED.length) {
      renderFeatured();
      featTimer = setInterval(() => {
        featIndex = (featIndex + 1) % FEATURED.length;
        renderFeatured();
      }, 6000);
    } else {
      featuredBox.hidden = true;
    }
    apply();
    if (initialPage > 1) goPage(initialPage);
  }
})();
