(() => {
  "use strict";

  const IDX = window.LIB_INDEX || [];
  const FEAT = window.LIB_FEATURED || [];
  const LIB = window.LIB;
  const TYPES = LIB.TYPES;
  const POSTER = (p) => LIB.posterUrl(p, 342);
  const POSTER_D = (p) => LIB.posterDirect(p, 342);
  const BACK = (p) => LIB.posterUrl(p, 780);
  const fa = LIB.fa;
  const app = document.getElementById("app");
  const bnav = document.getElementById("bnav");
  const toastEl = document.getElementById("toast");
  const favs = LIB.favorites();
  const isFav = (i) => favs.indexOf(i) !== -1;
  function toggleFav(i) {
    const k = favs.indexOf(i);
    if (k === -1) favs.push(i); else favs.splice(k, 1);
    LIB.saveFavorites(favs);
    return k === -1;
  }

  const esc = LIB.esc;
  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  };
  let toastTimer = 0;
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.hidden = true), 1700);
  }

  const norm = LIB.norm;
  const NORM = IDX.map((r) => norm(r[0]));

  // ---------- cards ----------
  function card(i) {
    const r = IDX[i];
    const b = el("button", "card");
    b.dataset.i = String(i);
    const dub = (r[4] & 16) ? '<span class="dub">دوبله</span>' : "";
    const rate = r[8] ? '<span class="rate">★ ' + Number(r[8]).toLocaleString("fa-IR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "</span>" : "";
    const img = r[7] ? '<img loading="lazy" src="' + POSTER(r[7]) + '" onerror="this.onerror=null;this.src=&quot;' + POSTER_D(r[7]) + '&quot;" alt="">' : "";
    b.innerHTML =
      '<div class="ph">' + img + rate + dub + "</div>" +
      '<div class="t">' + esc(r[0]) + "</div>" +
      '<div class="s">' + (TYPES[r[2]] || "") + (r[1] ? " · " + fa(r[1]) : "") + "</div>";
    return b;
  }
  function railRow(title, items, href, sub) {
    if (!items.length) return null;
    const sec = el("section", "rail");
    sec.appendChild(el("div", "rail-h", "<b>" + esc(title) + "</b>" + (sub ? "<span>" + esc(sub) + "</span>" : "") + (href ? '<a href="' + href + '">همه</a>' : "")));
    const sc = el("div", "rail-scroll");
    items.forEach((i) => sc.appendChild(card(i)));
    sec.appendChild(sc);
    return sec;
  }

  // ---------- data helpers (shared loader in lib.js) ----------
  const loadShard = LIB.loadShard;

  const isPlayable = LIB.isPlayable;
  const splitPlay = LIB.splitPlay;
  function playRow(i, label, links, cls) {
    const box = el("div", "pgrp");
    box.appendChild(el("span", "pgrp-h " + cls, label));
    const row = el("div", "prow");
    links.forEach((l) => {
      const b = el("button", "pbtn" + (cls === "dub" ? " go" : ""));
      b.textContent = "▶ " + (l[1] || "پخش");
      b.addEventListener("click", () => {
        const t = encodeURIComponent(IDX[i][0] + (l[1] ? " · " + l[1] : ""));
        location.href = "watch.html?u=" + encodeURIComponent(l[0]) + "&title=" + t + "&i=" + i + "&from=app";
      });
      row.appendChild(b);
    });
    box.appendChild(row);
    return box;
  }
  function dlRow(l) {
    const row = el("div", "dlrow");
    row.appendChild(el("span", "q", esc(l[1] || "نامشخص")));
    let name = "";
    try { name = decodeURIComponent(new URL(l[0]).pathname.split("/").pop() || ""); } catch (e) {}
    row.appendChild(el("span", "f", esc(name)));
    const a = el("a", "", "دانلود");
    a.href = l[0];
    a.target = "_blank";
    a.rel = "noopener";
    row.appendChild(a);
    const cp = el("button", "", "کپی");
    cp.addEventListener("click", () => {
      const done = () => toast("لینک کپی شد");
      if (navigator.clipboard) navigator.clipboard.writeText(l[0]).then(done, done);
      else done();
    });
    row.appendChild(cp);
    return row;
  }

  // ---------- shell ----------
  function topBar(title, sub, withSearch) {
    const t = el("div", "top");
    t.innerHTML =
      '<div class="logo"><i>ک</i><div><b>' + esc(title) + "</b><small>" + esc(sub) + "</small></div></div>" +
      (withSearch ? '<button type="button" class="tbtn" data-go="#/search">⌕</button>' : "") +
      '<button type="button" class="tbtn" data-go="#/saved">🔖</button>';
    return t;
  }

  // ---------- home ----------
  let heroTimer = 0;
  let heroIndex = 0;
  function heroNode() {
    const list = FEAT.length ? FEAT : [];
    const wrap = el("section", "hero");
    if (!list.length) return wrap;
    const item = list[0];
    wrap.innerHTML =
      '<div class="hero-bg" style="background-image:url(\'' + BACK(item.b || item.p) + '\')"></div>' +
      '<div class="hero-in">' +
      '<span class="hero-tag">پیشنهاد ویژه</span>' +
      '<h2 id="hT"></h2><p class="fa" id="hF"></p>' +
      '<div class="meta" id="hM"></div>' +
      '<div class="hero-acts">' +
      '<button type="button" class="btn-main" id="hGo">▶ تماشا</button>' +
      '<button type="button" class="btn-soft" id="hSave">＋ ذخیره</button>' +
      "</div></div>" +
      '<div class="dots" id="hD"></div>';

    function paint(k) {
      const it = list[k % list.length];
      wrap.querySelector(".hero-bg").style.backgroundImage = "url('" + BACK(it.b || it.p) + "')";
      wrap.querySelector("#hT").textContent = it.fa || it.en || it.t;
      wrap.querySelector("#hF").textContent = it.en && it.fa && it.en !== it.fa ? it.en : "";
      wrap.querySelector("#hM").innerHTML =
        (it.y ? '<span class="chip">' + fa(it.y) + "</span>" : "") +
        (it.r ? '<span class="chip imdb">TMDB ' + Number(it.r).toLocaleString("fa-IR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "</span>" : "") +
        (it.g || []).slice(0, 3).map((g) => '<span class="chip">' + esc(g) + "</span>").join("");
      wrap.querySelector("#hGo").onclick = () => go("#/t/" + it.i);
      const sb = wrap.querySelector("#hSave");
      sb.textContent = isFav(it.i) ? "✓ ذخیره شد" : "＋ ذخیره";
      sb.onclick = () => {
        const on = toggleFav(it.i);
        sb.textContent = on ? "✓ ذخیره شد" : "＋ ذخیره";
        toast(on ? "به ذخیره‌ها اضافه شد" : "از ذخیره‌ها حذف شد");
      };
      const d = wrap.querySelector("#hD");
      d.innerHTML = "";
      list.forEach((_, n) => {
        const dot = el("i", n === k % list.length ? "on" : "");
        dot.addEventListener("click", () => { heroIndex = n; paint(n); restartHero(); });
        d.appendChild(dot);
      });
    }
    paint(0);
    wrap.__paint = paint;
    return wrap;
  }
  function restartHero() {
    clearInterval(heroTimer);
    if (FEAT.length > 1) {
      heroTimer = setInterval(() => {
        const h = document.querySelector(".hero");
        if (!h || !h.__paint) return;
        heroIndex = (heroIndex + 1) % FEAT.length;
        h.__paint(heroIndex);
      }, 6500);
    }
  }

  function resumeRail() {
    if (!LIB.history) return null;
    const hist = LIB.history.read().filter((x) => x.i != null && IDX[x.i]);
    if (!hist.length) return null;
    const sec = el("section", "rail");
    sec.appendChild(el("div", "rail-h", "<b>ادامه تماشا</b><span>از همان‌جا که ماندی</span>"));
    const sc = el("div", "rail-scroll");
    hist.slice(0, 12).forEach((e) => {
      const c = card(e.i);
      c.classList.add("resume-card");
      const ph = c.querySelector(".ph") || c;
      if (e.dur > 0 && e.at > 0) {
        const bar = el("span", "resume-bar");
        bar.style.setProperty("--p", Math.max(2, Math.min(100, Math.round((e.at / e.dur) * 100))) + "%");
        ph.appendChild(bar);
      }
      c.addEventListener("click", (ev) => {
        ev.stopPropagation();
        let href = "watch.html?u=" + encodeURIComponent(e.u) + "&title=" + encodeURIComponent(e.t || IDX[e.i][0]) + "&i=" + e.i + "&from=app";
        if (e.s) href += "&s=" + encodeURIComponent(e.s);
        if (e.e) href += "&e=" + encodeURIComponent(e.e);
        if (e.at > 0) href += "&at=" + Math.floor(e.at);
        location.href = href;
      });
      sc.appendChild(c);
    });
    sec.appendChild(sc);
    return sec;
  }

  function renderHome() {
    clearInterval(heroTimer);
    app.innerHTML = "";
    app.appendChild(topBar("کتابخانه", IDX.length ? fa(IDX.length) + " عنوان" : "در حال بارگذاری…", true));
    const h = heroNode();
    app.appendChild(h);
    restartHero();
    app.appendChild(resumeRail() || document.createComment("resume"));

    const recent = IDX.map((_, i) => i).slice(0, 24);
    const dub = [];
    for (let i = 0; i < IDX.length && dub.length < 24; i++) if (IDX[i][4] & 16) dub.push(i);
    const movies = [];
    for (let i = 0; i < IDX.length && movies.length < 24; i++) if (IDX[i][2] === 0) movies.push(i);
    const series = [];
    for (let i = 0; i < IDX.length && series.length < 24; i++) if (IDX[i][2] === 1) series.push(i);
    const anime = [];
    for (let i = 0; i < IDX.length && anime.length < 24; i++) if (IDX[i][2] === 2 || IDX[i][2] === 3) anime.push(i);
    const best = IDX.map((_, i) => i).filter((i) => IDX[i][8] >= 7.5).slice(0, 24);

    [
      railRow("تازه‌ها", recent, "#/new", "به‌روزترین"),
      railRow("دوبله فارسی", dub, "#/movies?dub", "بدون زیرنویس"),
      railRow("فیلم‌ها", movies, "#/movies", ""),
      railRow("سریال‌ها", series, "#/series", ""),
      railRow("انیمه و انیمیشن", anime, "#/anime", ""),
      railRow("بالاترین امتیاز", best, "", "TMDB 7.5 به بالا"),
    ].forEach((n) => n && app.appendChild(n));
  }

  // ---------- lists ----------
  function renderList(route) {
    const base = route.replace(/^\//, "").split("?")[0];
    const onlyDub = route.indexOf("dub") !== -1;
    const typeMap = { movies: 0, series: 1, anime: 2, collections: 4 };
    const type = typeMap[base];
    const state = { dub: onlyDub, year: 0 };
    let shown = 60;

    const rows = () => IDX.map((r, i) => ({ r, i }))
      .filter(({ r }) => (base === "new" ? true : type == null ? true : base === "anime" ? [2,3].includes(r[2]) : r[2] === type))
      .filter(({ r }) => (state.dub ? (r[4] & 16) !== 0 : true))
      .filter(({ r }) => (state.year ? r[1] === state.year : true));

    app.innerHTML = "";
    app.appendChild(topBar(TYPES[type] || (base === "new" ? "تازه‌ها" : "کتابخانه"), fa(rows().length) + " عنوان", true));

    const head = el("div", "page-head");
    head.appendChild(el("h1", "", base === "new" ? "تازه‌ها" : TYPES[type] || "همه"));
    head.appendChild(el("p", "", "دوبله‌ها و نسخه‌های زیرنویس‌دار جدا هستند"));
    app.appendChild(head);

    const filters = el("div", "filters");
    const chips = [
      { t: "همه", on: !state.dub, fn: () => { state.dub = false; paintAll(); } },
      { t: "دوبله", on: state.dub, fn: () => { state.dub = true; paintAll(); } },
      { t: String(new Date().getFullYear()), on: state.year, fn: () => { state.year = state.year ? 0 : Number(String(new Date().getFullYear())); paintAll(); } },
    ];
    app.appendChild(filters);

    const grid = el("div", "grid");
    app.appendChild(grid);
    const moreWrap = el("div", "more-wrap");
    app.appendChild(moreWrap);

    function paintAll() {
      shown = 60;
      filters.innerHTML = "";
      chips.forEach((c) => {
        c.on = c.t === "دوبله" ? state.dub : c.t === "همه" ? !state.dub : !!state.year;
        const b = el("button", "fchip" + (c.on ? " on" : ""), esc(c.t));
        b.onclick = c.fn;
        filters.appendChild(b);
      });
      paintGrid();
    }
    function paintGrid() {
      grid.innerHTML = "";
      const list = rows();
      list.slice(0, shown).forEach(({ i }) => grid.appendChild(card(i)));
      moreWrap.innerHTML = "";
      if (list.length > shown) {
        const b = el("button", "more", "بیشتر (" + fa(list.length - shown) + ")");
        b.onclick = () => { shown += 60; paintGrid(); };
        moreWrap.appendChild(b);
      }
      if (!list.length) grid.innerHTML = '<div class="ld">چیزی پیدا نشد.</div>';
    }
    paintAll();
  }

  // ---------- search ----------
  let searchTimer = 0;
  function renderSearch() {
    app.innerHTML = "";
    app.appendChild(topBar("جستجو", "نام فیلم یا سریال", false));
    const box = el("div", "searchbox", '<span>⌕</span><input id="sq" type="search" placeholder="جستجو…" autocomplete="off">');
    app.appendChild(box);
    const grid = el("div", "grid");
    app.appendChild(grid);
    const input = box.querySelector("input");
    const run = () => {
      const toks = norm(input.value).split(" ").filter(Boolean);
      grid.innerHTML = "";
      if (!toks.length) {
        grid.innerHTML = '<div class="ld">نام فیلم یا سریال را بنویس.</div>';
        return;
      }
      let n = 0;
      for (let i = 0; i < IDX.length && n < 60; i++) {
        const hay = NORM[i];
        let ok = true;
        for (const t of toks) if (hay.indexOf(t) === -1) { ok = false; break; }
        if (!ok) continue;
        grid.appendChild(card(i));
        n++;
      }
      if (!n) grid.innerHTML = '<div class="ld">چیزی پیدا نشد. املای دیگری را امتحان کن.</div>';
    };
    input.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(run, 120); });
    run();
    setTimeout(() => input.focus(), 60);
  }

  // ---------- saved ----------
  function renderSaved() {
    app.innerHTML = "";
    app.appendChild(topBar("ذخیره‌ها", favs.length ? fa(favs.length) + " عنوان" : "خالی", true));
    const head = el("div", "page-head", "<h1>ذخیره‌ها</h1><p>عنوان‌هایی که برای بعد نگه داشته‌ای</p>");
    app.appendChild(head);
    if (!favs.length) {
      app.appendChild(el("div", "ld", "هنوز چیزی ذخیره نکرده‌ای.<br>در صفحهٔ هر عنوان دکمهٔ ذخیره را بزن."));
      return;
    }
    const grid = el("div", "grid");
    favs.slice().reverse().forEach((i) => { if (IDX[i]) grid.appendChild(card(i)); });
    app.appendChild(grid);
  }

  // ---------- detail ----------
  async function renderDetail(i) {
    const r = IDX[i];
    if (!r) { go("#/home"); return; }
    app.innerHTML = "";
    const hero = el("div", "dt-hero", '<div class="bg" id="dtbg"></div><button type="button" class="dt-back">‹</button><button type="button" class="dt-save' + (isFav(i) ? " on" : "") + '">' + (isFav(i) ? "✓" : "🔖") + "</button>");
    app.appendChild(hero);
    const body = el("div", "dt-body");
    app.appendChild(body);

    hero.querySelector(".dt-back").onclick = () => (history.length > 1 ? history.back() : go("#/home"));
    hero.querySelector(".dt-save").onclick = (e) => {
      const on = toggleFav(i);
      e.currentTarget.classList.toggle("on", on);
      e.currentTarget.textContent = on ? "✓" : "🔖";
      toast(on ? "ذخیره شد" : "حذف شد");
    };

    body.innerHTML =
      '<div class="dt-top"><div class="dt-poster">' + (r[7] ? '<img src="' + POSTER(r[7]) + '" onerror="this.onerror=null;this.src=&quot;' + POSTER_D(r[7]) + '&quot;" alt="">' : "") + "</div>" +
      '<div class="dt-titles"><h1>' + esc(r[0]) + "</h1><p id=" + '"dtSub"' + ">" + esc(TYPES[r[2]] || "") + (r[1] ? " · " + fa(r[1]) : "") + "</p>" +
      '<div class="dt-genres" id="dtG"></div></div></div>' +
      '<div class="dt-acts" id="dtActs"><button type="button" class="btn-main" id="dtPlay">▶ پخش آنلاین</button></div>' +
      '<p class="dt-ov" id="dtOv" hidden></p>' +
      '<div id="dtBody"></div>';

    const dtBody = body.querySelector("#dtBody");
    dtBody.innerHTML = '<div class="ld"><div class="spin"></div>در حال بارگذاری لینک‌ها…</div>';

    let shard;
    try {
      shard = await loadShard(r[6]);
    } catch (e) {
      dtBody.innerHTML = '<div class="ld">بارگذاری لینک‌ها ناموفق بود. اینترنت را بررسی کن.</div>';
      return;
    }
    const rec = (shard.recs && shard.recs[i - shard.start]) || {};

    if (rec.b) {
      const bg = hero.querySelector("#dtbg");
      bg.style.backgroundImage = "url('" + BACK(rec.b) + "')";
    } else if (r[7]) {
      hero.querySelector("#dtbg").style.backgroundImage = "url('" + BACK(r[7]) + "')";
    }

    const g = body.querySelector("#dtG");
    (rec.g || []).forEach((x) => g.appendChild(el("span", "chip", esc(x))));
    if (r[8]) g.appendChild(el("span", "chip imdb", "TMDB " + fa(r[8])));

    const ov = body.querySelector("#dtOv");
    if (rec.ov) { ov.textContent = rec.ov; ov.hidden = false; }

    // ---- series ----
    if (rec.s && rec.s.length) {
      let eps = 0;
      rec.s.forEach(([, list]) => { eps += list.length; });
      body.querySelector("#dtSub").textContent = [TYPES[r[2]], fa(r[1]), fa(rec.s.filter(([n]) => n > 0).length) + " فصل", fa(eps) + " قسمت"].filter(Boolean).join(" · ");

      const allLinks = [];
      rec.s.forEach(([, list]) => list.forEach(([, ls]) => ls.forEach((l) => allLinks.push(l))));
      const sp = splitPlay(allLinks);
      const play = body.querySelector("#dtPlay");
      const first = sp.dub[0] || sp.sub[0] || sp.other[0];
      if (!first) {
        play.disabled = true;
        play.textContent = "نسخهٔ قابل پخش نیست";
      } else {
        play.onclick = () => { location.href = "watch.html?u=" + encodeURIComponent(first[0]) + "&title=" + encodeURIComponent(r[0]) + "&i=" + i + "&from=app"; };
      }

      dtBody.innerHTML = "";
      dtBody.appendChild(el("div", "sec-t", "قسمت‌ها"));
      rec.s.forEach(([season, list], k) => {
        const det = el("details", "acc-season");
        if (k === 0) det.open = true;
        const seasonLinks = [];
        list.forEach(([, links]) => links.forEach((l) => seasonLinks.push(l)));
        const quals = [];
        seasonLinks.forEach((l) => { if (l[1] && !quals.includes(l[1])) quals.push(l[1]); });
        const hasDub = seasonLinks.some((l) => l[3]);
        const subs = [];
        seasonLinks.forEach((l) => { if (l[2] && l[2] !== "nosub" && !subs.includes(l[2])) subs.push(l[2]); });
        const full = list.every(([, links]) => links && links.length);

        const sum = el("summary", "", "");
        sum.innerHTML = '<span class="acc-head"><span class="acc-title">' + (season === 0 ? "بدون شمارهٔ فصل" : "فصل " + fa(season)) +
          '</span><span class="acc-badge ' + (full ? "ok" : "soon") + '">' + (full ? "کامل" : "در حال تکمیل") +
          '</span></span><span class="acc-tail"><span class="acc-count">' + fa(list.length) +
          ' قسمت</span><span class="acc-chev"></span></span>';
        const epA = el("a", "season-open", "صفحهٔ قسمت‌ها");
        epA.href = "episodes.html?i=" + i + "&s=" + season + "&from=app";
        epA.addEventListener("click", (e) => e.stopPropagation());
        const tail = sum.querySelector(".acc-tail");
        tail.insertBefore(epA, sum.querySelector(".acc-chev"));
        det.appendChild(sum);

        const body = el("div", "acc-body");
        body.appendChild(el("div", "acc-info",
          '<span class="acc-pill"><b>کیفیت</b> ' + (quals.length ? quals.join(" / ") : "نامشخص") +
          '</span><span class="acc-pill"><b>تعداد قسمت</b> ' + fa(list.length) +
          '</span><span class="acc-pill"><b>زبان</b> ' + (hasDub ? "دوبله فارسی" : subs.length ? "زیرنویس فارسی" : "نامشخص") + '</span>'));

        const grid = el("div", "acc-grid");
        list.forEach(([ep, links]) => {
          const cell = el("div", "acc-ep");
          cell.appendChild(el("span", "acc-ep-n", ep ? "قسمت " + fa(ep) : "بدون شماره"));
          if (!links || !links.length) {
            cell.classList.add("locked");
            cell.appendChild(el("span", "acc-lock", "🔒 قفل"));
          } else {
            const q = el("span", "acc-ep-q", esc(links[0][1] || "دانلود"));
            cell.appendChild(q);
            const acts = el("div", "acc-ep-acts");
            const pa = el("a", "acc-act play", "▶");
            acts.appendChild(pa);
            const dl = el("a", "acc-act dl", "⤓");
            dl.target = "_blank";
            dl.rel = "noopener";
            acts.appendChild(dl);
            const applyVersion = (l) => {
              q.textContent = l[1] || "دانلود";
              dl.href = l[0];
              dl.title = "دانلود قسمت" + (ep ? " " + fa(ep) : "") + (l[1] ? " · " + l[1] : "");
              if (LIB.isPlayable(l[0])) {
                pa.href = "watch.html?u=" + encodeURIComponent(l[0]) + "&title=" + encodeURIComponent(r[0]) + "&i=" + i + "&s=" + season + "&e=" + (ep || "") + "&from=app";
                pa.title = "پخش" + (l[1] ? " · " + l[1] : "");
                pa.classList.remove("off");
              } else {
                pa.removeAttribute("href");
                pa.classList.add("off");
                pa.title = "این نسخه در مرورگر پخش نمی‌شود؛ دانلودش کن";
              }
            };
            applyVersion(links[0]);
            cell.appendChild(acts);
            if (links.length > 1) {
              const ver = el("select", "ep-version");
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
        });
        body.appendChild(grid);
        det.appendChild(body);
        dtBody.appendChild(det);
      });
      return;
    }

    // ---- movie ----
    const main = rec.d || [];
    const dubs = rec.dub || [];
    const alt = rec.alt ? [rec.alt] : [];
    const all = main.concat(dubs, alt);
    const sp = splitPlay(all, dubs);
    const play = body.querySelector("#dtPlay");
    const first = sp.dub[0] || sp.sub[0] || sp.other[0];
    if (!first) {
      play.disabled = true;
      play.textContent = "نسخهٔ قابل پخش نیست";
    } else {
      play.onclick = () => { location.href = "watch.html?u=" + encodeURIComponent(first[0]) + "&title=" + encodeURIComponent(r[0]) + "&i=" + i + "&from=app"; };
    }

    dtBody.innerHTML = "";
    if (!all.length) {
      dtBody.appendChild(el("div", "note", "برای این عنوان لینکی ثبت نشده است."));
      return;
    }
    dtBody.appendChild(el("div", "sec-t", "نسخه‌های پخش"));
    if (sp.dub.length) dtBody.appendChild(playRow(i, "دوبله", sp.dub, "dub"));
    if (sp.sub.length) dtBody.appendChild(playRow(i, "زیرنویس‌دار", sp.sub, "sub"));
    if (sp.other.length) dtBody.appendChild(playRow(i, "سایر", sp.other, "oth"));

    if (main.length) {
      dtBody.appendChild(el("div", "sec-t", "دانلود"));
      main.forEach((l) => dtBody.appendChild(dlRow(l)));
    }
    if (dubs.length) {
      dtBody.appendChild(el("div", "sec-t", "دانلود دوبله"));
      dubs.forEach((l) => dtBody.appendChild(dlRow(l)));
    }
    if (alt.length) {
      dtBody.appendChild(el("div", "sec-t", "لینک جایگزین"));
      alt.forEach((l) => dtBody.appendChild(dlRow(l)));
    }
  }

  // ---------- router ----------
  function go(hash) {
    if (location.hash === hash) route();
    else location.hash = hash;
  }
  function route() {
    const h = location.hash || "#/home";
    clearInterval(heroTimer);
    if (h.indexOf("watch.html") !== -1) { location.href = h.slice(1); return; }
    if (h.indexOf("#/t/") === 0) {
      bnav.querySelectorAll("button").forEach((b) => b.classList.remove("on"));
      renderDetail(Number(h.slice(4)));
    } else if (h === "#/movies" || h === "#/movies?dub") renderList("/movies" + (h.indexOf("dub") !== -1 ? "?dub" : ""));
    else if (h === "#/series") renderList("/series");
    else if (h === "#/anime") renderList("/anime");
    else if (h === "#/new") renderList("/new");
    else if (h === "#/saved") renderSaved();
    else if (h === "#/search") renderSearch();
    else renderHome();

    const map = { "#/home": "#/home", "#/movies": "#/movies", "#/series": "#/series", "#/saved": "#/saved", "#/search": "#/search" };
    const target = map[h] || (h.indexOf("#/movies") === 0 ? "#/movies" : "");
    bnav.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.go === target));
    window.scrollTo({ top: 0 });
  }

  app.addEventListener("click", (e) => {
    const cardEl = e.target.closest(".card");
    if (cardEl) { go("#/t/" + cardEl.dataset.i); return; }
    const nav = e.target.closest("[data-go]");
    if (nav) { go(nav.dataset.go); return; }
    const a = e.target.closest("a[href^='#/']");
    if (a) { go(a.getAttribute("href")); return; }
  });
  bnav.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-go]");
    if (b) go(b.dataset.go);
  });
  window.addEventListener("hashchange", route);
  route();
})();
