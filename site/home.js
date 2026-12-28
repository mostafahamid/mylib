// Shared home screen for the website and the Android WebView.
(() => {
  "use strict";
  const {LIB,LIB_INDEX:rows} = window;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const icons = {
    play:'<path d="M6 4.8Q6 3 7.7 4L20 11.1q1.4.9 0 1.8L7.7 20Q6 21 6 19.2Z" fill="currentColor"/>',
    pause:'<path d="M8 5v14M16 5v14" stroke-width="4"/>',
    next:'<path d="m15 6-6 6 6 6"/>', prev:'<path d="m9 6 6 6-6 6"/>',
    bookmark:'<path d="M5 20V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v15l-7-4z"/>',
    check:'<path d="m4 12 5 5 11-11"/>',
    search:'<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
    info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.4"/>',
    home:'<path d="M3 10 12 3l9 7v10h-6v-7H9v7H3Z"/>',
    film:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 3v18M16 3v18M3 9h5m8 0h5M3 15h5m8 0h5"/>',
    tv:'<rect x="2" y="4" width="20" height="14" rx="3"/><path d="M9 21h6"/>'
  };
  LIB.icon = name => '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
  document.querySelectorAll(".bnav button i").forEach((el,i) => {
    el.innerHTML = LIB.icon(["home","film","tv","bookmark","search"][i]);
  });
  function button(label,icon,action) {
    const b = document.createElement("button");
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label",label);
    if (icon) b.innerHTML = LIB.icon(icon);
    b.onclick = action;
    return b;
  }
  function art(item,wide) {
    const img = new Image();
    const path = item.b || rows[item.i][7];
    const width = wide ? 1280 : 780;
    img.alt = "";
    img.decoding = "async";
    if (wide) img.fetchPriority = "high";
    else img.loading = "lazy";
    const sources = [...new Set([LIB.posterDirect(path,width),LIB.posterUrl(path,width),
      LIB.posterDirect(rows[item.i][7],500)].filter(Boolean))];
    img.onerror = () => sources.length ? img.src = sources.shift() : img.remove();
    img.src = sources.shift();
    return img;
  }

  function toggleFavorite(i) {
    const list = LIB.favorites();
    LIB.saveFavorites(list.includes(i) ? list.filter(j => j !== i) : [...list,i]);
  }
  LIB.showcase = (root,open,isSaved = i => LIB.favorites().includes(i),toggle = toggleFavorite) => {
    const picks = (window.LIB_FEATURED || []).filter(item => rows[item.i]?.[5]);
    root.hidden = !picks.length;
    if (root.hidden) return;
    root.setAttribute("aria-label","پیشنهاد ویژه");
    root.setAttribute("aria-roledescription","اسلایدشو");
    root.innerHTML = '<div class="scene-art"></div><div class="scene-content">' +
      '<div class="scene-copy"><div class="scene-tag"><i></i>انتخاب مای‌لیپ</div>' +
      '<h2 dir="auto"></h2><div class="scene-original" dir="rtl"></div>' +
      '<div class="scene-meta"></div><p></p></div><div class="scene-actions"></div>' +
      '<div class="scene-nav"><div class="scene-dots"></div></div></div>';
    const get = selector => root.querySelector(selector);
    const nav = get(".scene-nav");
    const dots = get(".scene-dots");
    let pos = 0, timer, paused = reduced.matches || !!navigator.connection?.saveData;
    let visible = false, over = false;
    const active = () => picks[pos];
    const trailer = button("پخش تیزر","play",() => {
      const item = active();
      LIB.playTrailer(item.fa,item.preview);
    });
    trailer.append("پخش تیزر");
    const details = button("جزئیات و دانلود","info",() => open(active().i));
    details.append("جزئیات و دانلود");
    const save = button("ذخیره","bookmark",() => { toggle(active().i); updateSave(); });
    get(".scene-actions").append(trailer,details,save);
    function updateSave() {
      const saved = isSaved(active().i);
      save.innerHTML = LIB.icon(saved ? "check" : "bookmark");
      save.title = saved ? "حذف از ذخیره‌ها" : "افزودن به ذخیره‌ها";
      save.setAttribute("aria-label",save.title);
      save.setAttribute("aria-pressed",String(saved));
    }
    const pause = button("توقف اسلایدها","pause",() => { paused = !paused; schedule(); });
    nav.prepend(button("پیشنهاد قبلی","prev",() => paint(pos-1)));
    nav.append(button("پیشنهاد بعدی","next",() => paint(pos+1)),pause);
    nav.hidden = picks.length < 2;
    picks.forEach((item,i) => dots.append(button(item.fa,null,() => paint(i))));
    function schedule() {
      clearTimeout(timer);
      const stop = paused || document.hidden || over || !visible || picks.length < 2;
      root.classList.toggle("is-still",stop);
      pause.innerHTML = LIB.icon(paused ? "play" : "pause");
      pause.title = paused ? "شروع اسلایدها" : "توقف اسلایدها";
      pause.setAttribute("aria-label",pause.title);
      if (!stop) timer = setTimeout(() => {
        if (root.querySelector(":focus-visible") || document.querySelector("dialog[open]")) schedule();
        else paint(pos+1);
      },10500);
    }
    function paint(n) {
      pos = (n+picks.length) % picks.length;
      const item = active(), row = rows[item.i];
      const bg = art(item,true);
      get(".scene-art").replaceChildren(bg);
      const heroEn = item.en || item.fa;
      const heroFa = item.fa && item.fa !== heroEn ? item.fa : "";
      const heroTitle = get("h2");
      heroTitle.textContent = heroEn;
      heroTitle.dir = /[A-Za-z]/.test(heroEn) ? "ltr" : "rtl";
      get(".scene-original").textContent = heroFa;
      get(".scene-original").hidden = !heroFa;
      const meta = get(".scene-meta");
      meta.replaceChildren();
      const parts = [row[8] && "★ " + LIB.fa(row[8],1), LIB.TYPES[row[2]],
        row[1] && row[1].toLocaleString("fa-IR",{useGrouping:false}), ...(item.g || []).slice(0,2)];
      for (const label of parts.filter(Boolean)) {
        const part = document.createElement("span");
        part.textContent = label;
        if (label.startsWith("★")) part.className = "scene-rating";
        meta.append(part);
      }
      get("p").textContent = item.ov;
      trailer.hidden = !item.preview;
      updateSave();
      Array.from(dots.children).forEach((el,i) => el.setAttribute("aria-current",String(i === pos)));
      schedule();
    }
    let start;
    root.ontouchstart = e => { start = e.touches[0]; };
    root.ontouchend = e => {
      const end = e.changedTouches[0];
      if (!start || !end) return;
      const dx = end.clientX - start.clientX;
      if (Math.abs(dx) > 55 && Math.abs(dx) > 2*Math.abs(end.clientY - start.clientY)) paint(pos + Math.sign(dx));
    };
    root.onkeydown = e => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        paint(pos + (e.key === "ArrowLeft" ? 1 : -1));
      }
    };
    root.onpointerenter = e => { if (e.pointerType === "mouse") { over = true; schedule(); } };
    root.onpointerleave = () => { over = false; schedule(); };
    const observer = new IntersectionObserver(entries => { visible = entries[0].isIntersecting; schedule(); });
    observer.observe(root);
    document.addEventListener("visibilitychange",schedule);
    paint(0);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange",schedule);
      stopClip();
    };
  };

  LIB.railControls = (head,track) => {
    const group = document.createElement("div");
    group.className = "rail-controls";
    for (const step of [1,-1]) {
      group.append(button(step === 1 ? "قبلی" : "بعدی",step === 1 ? "prev" : "next",() => {
        track.scrollBy({left:step * track.clientWidth * .85,behavior:reduced.matches ? "instant" : "smooth"});
      }));
    }
    head.append(group);
  };

  let stopClip = () => {};
  document.addEventListener("visibilitychange",() => { if (document.hidden) stopClip(); });
  window.addEventListener("pagehide",() => stopClip());
  function hoverPreview(card,src) {
    card.onpointerenter = e => {
      if (e.pointerType !== "mouse" || reduced.matches || navigator.connection?.saveData) return;
      stopClip();
      const video = document.createElement("video");
      video.muted = video.playsInline = true;
      video.setAttribute("aria-hidden","true");
      video.onplaying = () => video.classList.add("playing");
      let dispose;
      const timer = setTimeout(() => {
        if (!card.isConnected || document.hidden) return;
        card.prepend(video);
        dispose = LIB.attachPreview(video,src,() => video.play().catch(stop),stop,true);
      },650);
      const stop = () => {
        clearTimeout(timer);
        video.onplaying = null;
        dispose?.();
        video.remove();
        if (stopClip === stop) stopClip = () => {};
      };
      stopClip = stop;
      card.onpointerleave = stop;
      card.onpointercancel = stop;
      video.onended = stop;
    };
  }

  LIB.teaserRail = () => {
    const clips = window.LIB_CLIPS || [];
    if (!clips.length) return null;
    const section = document.createElement("section");
    section.className = "clip-rail";
    section.innerHTML = '<div class="clip-heading"><h2>تیزرهای منتخب</h2></div><div class="clip-track"></div>';
    const track = section.lastChild;
    LIB.railControls(section.firstChild,track);
    for (const item of clips) {
      const card = button("پخش تیزر " + item.fa,null,() => {
        stopClip();
        LIB.playTrailer(item.fa,item.preview);
      });
      card.className = "clip";
      const label = document.createElement("b");
      label.textContent = item.fa;
      const icon = document.createElement("span");
      icon.innerHTML = LIB.icon("play");
      card.append(art(item,false),icon,label);
      hoverPreview(card,item.preview);
      track.append(card);
    }
    return section;
  };
})();
