(() => {
  "use strict";

  const IDX = window.LIB_INDEX || [];
  const LIB = window.LIB;
  const fa = LIB.fa;
  const $ = (s) => document.querySelector(s);

  const params = new URLSearchParams(location.search);
  const index = Number(params.get("i"));
  const wantedSeason = params.get("s") === null ? null : Number(params.get("s"));

  const grid = $("#epsGrid");
  const emptyBox = $("#epsEmpty");
  const seasonsBox = $("#epsSeasons");
  const seasonTitle = $("#epsSeasonTitle");
  const seasonSub = $("#epsSeasonSub");
  const titleEl = $("#epsTitle");
  const subEl = $("#epsSub");
  const metaEl = $("#epsMeta");
  const heroBg = $("#epsHeroBg");
  const backL = $("#epsBack");
  const detailsL = $("#epsDetails");

  let rec = null;
  let activeSeason = null;

  function seasonLabel(n) {
    return n > 0 ? "فصل " + fa(n) : "بدون شمارهٔ فصل";
  }

  function episodeLinks(links) {
    const playable = links.filter((l) => LIB.isPlayable(l[0]));
    const pool = playable.length ? playable : links;
    if (!pool.length) return null;
    const g = LIB.splitPlay(pool);
    return g.dub[0] || g.sub[0] || g.other[0] || pool[0];
  }

  function watchHref(link, season, ep) {
    const meta = [link[1], link[2] === "soft" ? "softsub" : link[2] === "hard" ? "hardsub" : "", link[3] ? "دوبله" : ""]
      .filter(Boolean)
      .join(" · ");
    const title = [IDX[index][0], season > 0 ? "فصل " + fa(season) : "", ep ? "قسمت " + fa(ep) : "", meta]
      .filter(Boolean)
      .join(" · ");
    let href = "watch.html?u=" + encodeURIComponent(link[0]) + "&title=" + encodeURIComponent(title) + "&i=" + index;
    if (season > 0) href += "&s=" + season;
    if (ep) href += "&e=" + ep;
    return href;
  }

  function qualitiesOf(links) {
    const seen = new Set();
    const out = [];
    for (const l of links) {
      const q = (l[1] || "").trim();
      if (q && !seen.has(q)) {
        seen.add(q);
        out.push({ label: q, dub: !!l[3] });
      }
    }
    return out.slice(0, 4);
  }

  function backdropUrl() {
    if (rec && rec.b) return LIB.posterUrl(rec.b, 1280);
    const r = IDX[index] || [];
    return r[7] ? LIB.posterUrl(r[7], 780) : "";
  }

  function renderSeasons() {
    seasonsBox.textContent = "";
    rec.s.forEach(([season, eps]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "eps-season-btn" + (season === activeSeason ? " on" : "");
      const name = document.createElement("span");
      name.className = "es-name";
      name.textContent = seasonLabel(season);
      const cnt = document.createElement("span");
      cnt.className = "es-cnt";
      cnt.textContent = fa(eps.length) + " قسمت";
      b.append(name, cnt);
      if (season === activeSeason) b.setAttribute("aria-current", "true");
      b.addEventListener("click", () => selectSeason(season, true));
      seasonsBox.appendChild(b);
    });
  }

  function renderEpisodes() {
    const entry = rec.s.find(([n]) => n === activeSeason);
    const eps = entry ? entry[1] : [];
    seasonTitle.textContent = seasonLabel(activeSeason);
    seasonSub.textContent = eps.length
      ? fa(eps.length) + " قسمت برای این فصل ثبت شده است."
      : "";
    grid.textContent = "";
    emptyBox.hidden = eps.length > 0;
    if (!eps.length) return;

    const bg = backdropUrl();
    const frag = document.createDocumentFragment();

    eps.forEach(([ep, links]) => {
      let link = episodeLinks(links);
      const card = document.createElement("article");
      card.className = "eps-card";

      const art = document.createElement("a");
      art.className = "eps-art";
      art.href = link ? watchHref(link, activeSeason, ep) : "#";
      if (!link) {
        art.setAttribute("aria-disabled", "true");
        art.addEventListener("click", (e) => e.preventDefault());
      }
      art.setAttribute("aria-label", (ep ? "پخش قسمت " + fa(ep) : "پخش") + " — " + IDX[index][0]);
      if (bg) art.style.backgroundImage = 'url("' + bg + '")';
      const shade = document.createElement("span");
      shade.className = "eps-art-shade";
      const num = document.createElement("b");
      num.className = "eps-num";
      num.textContent = ep ? fa(ep) : "•";
      art.append(shade, num);
      const play = document.createElement("span");
      play.className = "eps-play";
      play.textContent = "▶";
      art.appendChild(play);
      if (link) {
        const dur = document.createElement("span");
        dur.className = "eps-q-badge";
        dur.textContent = link[1] || "";
        if (dur.textContent) art.appendChild(dur);
      }
      card.appendChild(art);

      const body = document.createElement("div");
      body.className = "eps-card-body";
      const h = document.createElement("h3");
      h.textContent = ep ? "قسمت " + fa(ep) : "قسمت بدون شماره";
      body.appendChild(h);

      const qs = qualitiesOf(links);
      if (qs.length) {
        const qrow = document.createElement("div");
        qrow.className = "eps-q-row";
        for (const q of qs) {
          const chip = document.createElement("span");
          chip.className = "eps-q-chip" + (q.dub ? " dub" : "");
          chip.textContent = q.label + (q.dub ? " دوبله" : "");
          qrow.appendChild(chip);
        }
        body.appendChild(qrow);
      }

      const acts = document.createElement("div");
      acts.className = "eps-acts";
      if (link) {
        if (ep) body.append(LIB.seenButton(index, activeSeason, ep));
        const b = document.createElement("a");
        b.className = "eps-watch";
        b.href = watchHref(link, activeSeason, ep);
        b.textContent = "▶ پخش";
        acts.appendChild(b);
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "eps-copy";
        copy.textContent = "⧉";
        copy.title = "کپی لینک";
        copy.addEventListener("click", () => LIB.copyText(link[0]).then(() => toast("لینک کپی شد")));
        acts.appendChild(copy);
        const download = document.createElement("a");
        download.className = "eps-copy";
        download.textContent = "↓";
        download.title = "دانلود";
        download.href = link[0];
        download.rel = "noopener";
        download.target = "_blank";
        acts.append(download);
        const version = document.createElement("select");
        version.className = "ep-version";
        version.setAttribute("aria-label", "انتخاب نسخه");
        links.forEach((v,k) => version.add(new Option([v[1] || "نسخهٔ " + fa(k+1),
          v[3] && "دوبله", v[2] === "hard" && "چسبیده", v[2] === "soft" && "زیرنویس"].filter(Boolean).join(" · "), k)));
        version.value = links.indexOf(link);
        version.onchange = () => {
          link = links[Number(version.value)];
          art.href = b.href = watchHref(link, activeSeason, ep);
          download.href = link[0];
          const badge = art.querySelector(".eps-q-badge");
          if (badge) badge.textContent = link[1] || "";
        };
        body.querySelector(".eps-q-row")?.remove();
        body.append(version);
      } else {
        const note = document.createElement("span");
        note.className = "eps-note";
        note.textContent = "لینکی ثبت نشده";
        acts.appendChild(note);
      }
      body.appendChild(acts);
      card.appendChild(body);
      frag.appendChild(card);
    });

    grid.appendChild(frag);
  }

  function selectSeason(season, pushUrl) {
    activeSeason = season;
    renderSeasons();
    renderEpisodes();
    if (pushUrl) {
      const u = new URL(location.href);
      u.searchParams.set("s", String(season));
      history.replaceState(null, "", u.toString());
    }
  }

  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (el.hidden = true), 1600);
  }

  function fail(msg) {
    titleEl.textContent = "سریال پیدا نشد";
    subEl.textContent = msg;
    grid.innerHTML = '<div class="eps-ld">' + msg + ' <a href="index.html">بازگشت به کتابخانه</a></div>';
    emptyBox.hidden = true;
  }

  async function start() {
    if (!Number.isFinite(index) || index < 0 || index >= IDX.length) {
      fail("پیوند ممکن است ناقص یا قدیمی باشد.");
      return;
    }
    const r = IDX[index];
    document.title = "قسمت‌های " + r[0] + " | کتابخانهٔ من";
    titleEl.textContent = r[0];
    backL.href = "details.html?i=" + index;
    detailsL.href = "details.html?i=" + index;

    let shard;
    try {
      shard = await LIB.loadShard(r[6]);
    } catch (e) {
      fail("بارگذاری اطلاعات سریال ناموفق بود. اینترنت را بررسی کن.");
      return;
    }
    rec = (shard.recs && shard.recs[index - shard.start]) || {};
    if (!rec.s || !rec.s.length) {
      fail("برای این عنوان فصلی ثبت نشده است.");
      return;
    }

    if (rec.b) heroBg.style.backgroundImage = 'url("' + backdropUrl() + '")';
    else if (r[7]) heroBg.style.backgroundImage = 'url("' + LIB.posterUrl(r[7], 780) + '")';

    const seasonCount = rec.s.filter(([n]) => n > 0).length;
    let epCount = 0;
    rec.s.forEach(([, list]) => (epCount += list.length));
    subEl.textContent = [LIB.TYPES[r[2]], r[1] ? fa(r[1]) : "", rec.n && rec.n !== r[0] ? rec.n : ""]
      .filter(Boolean)
      .join(" · ");
    metaEl.textContent = "";
    [seasonCount ? fa(seasonCount) + " فصل" : "", fa(epCount) + " قسمت", r[8] ? "★ IMDb " + fa(r[8], 1) : ""]
      .filter(Boolean)
      .forEach((t) => {
        const s = document.createElement("span");
        s.className = "gchip";
        s.textContent = t;
        metaEl.appendChild(s);
      });

    const seasons = rec.s.map(([n]) => n);
    const initial = wantedSeason !== null && seasons.includes(wantedSeason) ? wantedSeason : seasons[0];
    selectSeason(initial, false);
  }

  start();
})();
