(() => {
  "use strict";
  const params = new URLSearchParams(location.search);
  const videoUrl = params.get("u") || "";
  const itemIndex = params.has("i") ? Number(params.get("i")) : NaN;
  const label = params.get("title") || "";

  const $ = (s) => document.querySelector(s);
  const hasNative = () => !!(window.Android && typeof window.Android.playVideo === "function");
  let PV = null;   // <video> for mp4/webm
  let MP = null;   // movi-player instance for mkv
  let MPEL = null; // <movi-player> element
  let uiTimer = null;

  // one adapter for both players, so every gesture works the same way
  const media = () => PV || MP;
  function mDur() {
    const m = media();
    const d = m ? Number(m.duration) : 0;
    return isFinite(d) && d > 0 ? d : 0;
  }
  function mTime() {
    const m = media();
    const t = m ? Number(m.currentTime) : 0;
    return isFinite(t) && t > 0 ? t : 0;
  }
  function mVolume() {
    const m = media();
    return m ? (m.muted ? 0 : Number(m.volume) || 0) : 1;
  }
  function mSeek(t) {
    const m = media(); if (!m) return;
    try { m.currentTime = t; } catch (e) {}
  }
  function mToggle() {
    const m = media(); if (!m) return;
    try {
      if (m.paused) { const q = m.play(); if (q && q.catch) q.catch(() => {}); }
      else m.pause();
    } catch (e) {}
  }

  const pTitle = $("#pTitle");
  if (pTitle) {
    if (label) pTitle.textContent = label;
    else if (!isNaN(itemIndex) && window.LIB_INDEX && window.LIB_INDEX[itemIndex]) pTitle.textContent = window.LIB_INDEX[itemIndex][0];
    else pTitle.textContent = "پخش";
  }

  const VOLK = "zc_vol", MUTEK = "zc_mute";
  function savedVol() {
    try { const s = localStorage.getItem(VOLK); if (s !== null) return Math.max(0, Math.min(1, parseFloat(s) || 0)); } catch (e) {}
    return 1;
  }
  function savedMute() { try { return localStorage.getItem(MUTEK) === "1"; } catch (e) { return false; } }
  function applyVol(v) { if (v) { v.volume = savedVol(); v.muted = savedMute(); } syncVolUI(); }
  function setVol(x, unmute) {
    const v = media(); if (!v) return;
    v.volume = Math.max(0, Math.min(1, x));
    if (unmute) v.muted = false;
    try { localStorage.setItem(VOLK, String(v.volume)); } catch (e) {}
    syncVolUI();
  }
  function toggleMute() {
    const v = media(); if (!v) return;
    v.muted = !v.muted;
    try { localStorage.setItem(MUTEK, v.muted ? "1" : "0"); } catch (e) {}
    syncVolUI();
  }
  function syncVolUI() {
    const s = $("#pVol"); if (!s) return;
    const v = media();
    const val = v ? (v.muted ? 0 : v.volume) : savedVol();
    const pct = Math.round((val || 0) * 100);
    s.value = pct;
    s.style.backgroundSize = pct + "% 100%";
    s.disabled = !v;
    const m = $("#pMute"); if (!m) return;
    const off = v ? (v.muted || pct === 0) : pct === 0;
    m.textContent = off ? "🔇" : pct < 55 ? "🔉" : "🔊";
  }

  function faT(s) {
    if (!isFinite(s) || s < 0) s = 0;
    const m = Math.floor(s / 60);
    const r = Math.floor(s % 60);
    return m + ":" + (r < 10 ? "0" : "") + r;
  }
  function tickT() {
    const dur = mDur(); if (!dur) return;
    const cur = mTime();
    const pct = (cur / dur) * 100;
    const seek = $("#pSeek");
    if (seek) { seek.value = pct; seek.style.backgroundSize = pct + "% 8px, 100% 8px"; }
    const time = $("#pTime");
    if (time) time.textContent = faT(cur) + " / " + faT(dur);
  }
  function playerErrorText(v) {
    const code = v && v.error ? v.error.code : 0;
    if (code === 1) return "پخش ویدیو متوقف شد.";
    if (code === 2) return "خطای شبکه یا دسترسی به فایل ویدیو رخ داد.";
    if (code === 3) return "کدک یا فرمت تصویر/صوت این فایل توسط مرورگر قابل رمزگشایی نیست.";
    if (code === 4) return "فرمت این فایل در مرورگر پشتیبانی نمی‌شود.";
    return "مرورگر این فایل را پخش نکرد.";
  }

  function bindVideo(v) {
    v.addEventListener("loadedmetadata", () => { const s = $("#pSeek"); if (s && v.duration && isFinite(v.duration)) s.max = 100; tickT(); });
    v.addEventListener("timeupdate", tickT);
    v.addEventListener("durationchange", () => { const s = $("#pSeek"); if (s && v.duration && isFinite(v.duration)) s.max = 100; });
    v.addEventListener("playing", () => { const p = $("#pPlay"); if (p) p.textContent = "⏸"; wakeUI(); });
    v.addEventListener("pause", () => { const p = $("#pPlay"); if (p) p.textContent = "▶"; wakeUI(); });
    v.addEventListener("ended", () => { const p = $("#pPlay"); if (p) p.textContent = "↻"; });
    v.addEventListener("volumechange", syncVolUI);
    v.addEventListener("error", () => {
      const t = $("#pTime");
      if (t) t.textContent = "پخش نشد";
      const reason = playerErrorText(v);
      const extra = hasNative()
        ? ' از دکمهٔ «پخش در برنامه» استفاده کن یا لینک را در VLC باز کن.'
        : ' لینک را در VLC یا یک پلیر دیگر باز کن.';
      showMsg(reason + extra);
    });
  }
  function showMsg(html) {
    const m = $("#pmsg"); if (!m) return;
    m.innerHTML = html;
    m.classList.add("on");
    m.hidden = false;
  }
  function closeOldVideo() {
    MP = null; MPEL = null;
    $("#player").classList.remove("mkv");
    const scr = $("#pscr");
    const old = scr.querySelector("video, movi-player");
    if (old) { try { old.pause(); } catch (_) {} try { old.removeAttribute("src"); } catch (_) {} try { old.load(); } catch (_) {} old.remove(); }
  }
  function isMkv(src) { return /\.mkv(\?|$)/i.test(String(src || "")); }
  function mountVideo(src) {
    closeOldVideo();
    const cleanSrc = String(src || "").trim();
    if (!cleanSrc) {
      showMsg("لینک پخش نامعتبر است.");
      return;
    }

    const scr = $("#pscr");
    const ui = $("#pui");
    if (!scr) return;

    if (isMkv(cleanSrc)) {
      PV = null;
      if (ui) ui.style.display = "";
      $("#player").classList.add("mkv");

      const mp = document.createElement("movi-player");
      mp.setAttribute("src", cleanSrc);
      mp.setAttribute("controls", "");
      mp.setAttribute("autoplay", "");
      mp.setAttribute("playsinline", "");
      mp.style.width = "100%";
      mp.style.height = "100%";
      scr.appendChild(mp);
      MPEL = mp;
      MP = mp;
      $("#player").classList.add("on");
      applyVol(MP);
      applyZoom();

      let startTries = 0;
      const startIt = () => {
        if (!mp.isConnected) return;
        if (mp.duration && isFinite(mp.duration)) {
          try {
            const q = mp.play();
            if (q && q.catch) q.catch(() => {});
          } catch (_) {}
          return;
        }
        if (startTries++ < 80) {
          setTimeout(startIt, 250);
        } else if (!mDur()) {
          showMsg(
            "پخش MKV در مرورگر طول کشید یا پشتیبانی نشد. از «پخش در برنامه» یا VLC استفاده کن."
          );
        }
      };
      startIt();

      if (!window.__moviLoaded) {
        window.__moviLoaded = true;
        const s = document.createElement("script");
        s.type = "module";
        s.src = "https://cdn.jsdelivr.net/npm/movi-player/dist/element.js";
        s.onerror = () => {
          window.__moviLoaded = false;
          showMsg(
            "ماژول پخش MKV لود نشد. لینک را در VLC یا از طریق «پخش در برنامه» باز کن."
          );
        };
        document.head.appendChild(s);
      }

      const enableSubs = () => {
        let attempts = 0;
        const tryEnable = async () => {
          let ok = false;
          try {
            const pt = mp.player;
            const tracks = pt && pt.getSubtitleTracks ? pt.getSubtitleTracks() : [];
            if (tracks && tracks.length) {
              const faTrack =
                tracks.find(
                  (t) =>
                    /^(per|fas|fa|ایران)/i.test(String(t.language || "")) ||
                    /persian|farsi|فارسی/i.test(String(t.label || ""))
                ) || tracks[0];
              const sel = mp.selectSubtitleTrack
                ? mp.selectSubtitleTrack(faTrack.id)
                : pt.selectSubtitleTrack(faTrack.id);
              const res = await Promise.resolve(sel);
              ok = res !== false;
            }
          } catch (_) {}
          if (!ok && attempts++ < 40) setTimeout(tryEnable, 500);
        };
        tryEnable();
      };
      enableSubs();
      return;
    }

    if (ui) ui.style.display = "";
    const v = document.createElement("video");
    v.playsInline = true;
    v.autoplay = true;
    v.preload = "auto";
    v.controls = false;
    v.setAttribute("playsinline", "");
    v.setAttribute("webkit-playsinline", "");
    v.src = cleanSrc;

    const subUrl = params.get("s") || params.get("sub");
    if (subUrl) {
      const tr = document.createElement("track");
      tr.kind = "subtitles";
      tr.label = "زیرنویس فارسی";
      tr.srclang = "fa";
      tr.src = subUrl;
      tr.default = true;
      v.appendChild(tr);
    }

    PV = v;
    applyVol(v);
    scr.appendChild(v);
    bindVideo(v);
    $("#player").classList.add("on");
    applyZoom();
    wakeUI();

    const go = () => {
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    };
    v.addEventListener("loadedmetadata", go, { once: true });
    v.addEventListener("canplay", go, { once: true });
  }
  function togglePlay() { mToggle(); }
  function skip(sec) {
    const dur = mDur(); if (!dur) return;
    mSeek(Math.max(0, Math.min(dur - 0.5, mTime() + sec)));
    wakeUI(); tickT();
  }
  function wakeUI() {
    const ui = $("#pui"); if (!ui) return;
    ui.classList.remove("hid");
    clearTimeout(uiTimer);
    uiTimer = setTimeout(() => { const m = media(); if (m && !m.paused) ui.classList.add("hid"); }, 3200);
  }
  function flipUI() { const ui = $("#pui"); if (!ui) return true; ui.classList.toggle("hid"); return !ui.classList.contains("hid"); }

  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function toggleFull() {
    const el = $("#player"), v = PV;
    if (fsElement()) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) exit.call(document);
      return;
    }
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (req) {
      const p = req.call(el);
      if (p && p.catch) p.catch(() => { if (v && v.webkitEnterFullscreen) v.webkitEnterFullscreen(); });
      return;
    }
    if (v && v.webkitEnterFullscreen) { v.webkitEnterFullscreen(); return; }
  }

  function closePlayer() {
    closeOldVideo(); PV = null;
    if (fsElement()) { const ex = document.exitFullscreen || document.webkitExitFullscreen; if (ex) ex.call(document); }
    $("#player").classList.remove("on");
    if (params.get("from") === "app") history.back();
    else if (!isNaN(itemIndex)) location.href = "details.html?i=" + itemIndex;
    else history.back();
  }

  // wire UI
  const pPlay = $("#pPlay"); if (pPlay) pPlay.onclick = togglePlay;
  const pB10 = $("#pB10"); if (pB10) pB10.onclick = () => skip(-10);
  const pF10 = $("#pF10"); if (pF10) pF10.onclick = () => skip(10);
  const pSeek = $("#pSeek");
  if (pSeek) pSeek.oninput = (e) => {
    const dur = mDur(); if (!dur) return;
    mSeek((+e.target.value / 100) * dur);
    wakeUI();
  };
  const pVol = $("#pVol"); if (pVol) pVol.oninput = (e) => setVol((+e.target.value) / 100, true);
  const pMute = $("#pMute"); if (pMute) pMute.onclick = toggleMute;
  const pFull = $("#pFull"); if (pFull) pFull.onclick = toggleFull;
  const pClose = $("#pClose"); if (pClose) pClose.onclick = closePlayer;
  const pPip = $("#pPip");
  if (pPip) pPip.onclick = async () => {
    const v = PV; if (!v) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch (e) { /* ignore */ }
  };
  const pVlc = $("#pVlc");
  if (pVlc) pVlc.onclick = () => {
    if (!videoUrl) return;
    if (hasNative()) {
      try { window.Android.playVideo(videoUrl); } catch (e) { location.href = videoUrl; }
    } else {
      window.open(videoUrl, "_blank", "noopener");
    }
  };
  const pNative = $("#pnative");
  if (pNative) {
    pNative.hidden = !hasNative();
    if (hasNative()) pNative.onclick = () => {
      try { if (PV) PV.pause(); } catch (_) {}
      try { if (MP) MP.pause(); } catch (_) {}
      window.Android.playVideo(videoUrl);
    };
  }

  ["mousemove", "touchstart"].forEach((ev) => {
    const pl = $("#player");
    if (pl) pl.addEventListener(ev, () => wakeUI(), { passive: true });
  });

  document.addEventListener("keydown", (e) => {
    if (!$("#player").classList.contains("on")) return;
    wakeUI();
    if (!media()) return;
    const k = e.key;
    const a = document.activeElement;
    const tn = a && a.tagName;
    if (tn === "INPUT" || tn === "SELECT" || tn === "TEXTAREA") {
      if (tn === "INPUT" && (k === "Enter" || k === " ")) { e.preventDefault(); togglePlay(); }
      return;
    }
    if (a && $("#player").contains(a) && /^(BUTTON|A|SUMMARY|LABEL)$/.test(tn) && (k === "Enter" || k === " ")) return;
    if (k === "Enter" || k === " ") { e.preventDefault(); togglePlay(); }
    else if (k === "ArrowLeft") { e.preventDefault(); skip(-10); }
    else if (k === "ArrowRight") { e.preventDefault(); skip(10); }
    else if (k === "ArrowUp") { e.preventDefault(); setVol(mVolume() + 0.1, true); }
    else if (k === "ArrowDown") { e.preventDefault(); setVol(mVolume() - 0.1, true); }
    else if (k === "m" || k === "M") toggleMute();
    else if (k === "f" || k === "F") toggleFull();
    else if (k === "Home") { e.preventDefault(); mSeek(0); }
    else if (k === "End") { e.preventDefault(); mSeek(mDur() - 1); }
  });

  // ---------- gestures: seek / volume / brightness / pinch zoom / tap to hide ----------
  const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
  const ZKEY = "zc_zoom", BKEY = "zc_bright";
  let zoom = 1, bright = 1;
  try { zoom = clampN(parseFloat(localStorage.getItem(ZKEY)) || 1, 1, 3); } catch (e) {}
  try { bright = clampN(parseFloat(localStorage.getItem(BKEY)) || 1, 0.15, 1); } catch (e) {}

  const gdim = $("#gdim"), hud = $("#hud"), hudIcon = $("#hudIcon"), hudText = $("#hudText");
  let hudTimer = 0;
  function hudShow(icon, text) {
    if (!hud) return;
    if (hudIcon) hudIcon.textContent = icon;
    if (hudText) hudText.textContent = text;
    hud.classList.add("on");
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => hud.classList.remove("on"), 900);
  }
  function applyZoom() {
    const el = PV || MPEL;
    if (!el) return;
    el.style.transform = zoom === 1 ? "" : "scale(" + zoom + ")";
  }
  function setZoom(z) {
    zoom = clampN(z, 1, 3);
    try { localStorage.setItem(ZKEY, String(zoom)); } catch (e) {}
    applyZoom();
    hudShow("🔍", "اندازه " + zoom.toFixed(1) + "×");
  }
  function applyBright() {
    if (gdim) gdim.style.opacity = String(Math.round((1 - bright) * 100) / 100);
  }
  function setBright(b) {
    bright = clampN(b, 0.15, 1);
    try { localStorage.setItem(BKEY, String(bright)); } catch (e) {}
    applyBright();
  }
  const zoomBtn = $("#pZoom");
  if (zoomBtn) zoomBtn.onclick = () => {
    const steps = [1, 1.5, 2, 3];
    setZoom(steps.find((s) => s > zoom + 0.01) || 1);
    wakeUI();
  };
  applyBright();

  const scrEl = $("#pscr");
  const uiEl = $("#pui");
  let gx = 0, gy = 0, gt = 0, gMode = "", gStart = 0, gVol0 = 1, gBright0 = 1, gMoved = false, gPinch = 0, gZoom0 = 1;
  const touchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

  function gStartEvt(e) {
    if (!media() || !scrEl) return;
    if (e.touches.length === 2) {
      gMode = "pinch";
      gPinch = touchDist(e.touches);
      gZoom0 = zoom;
      gMoved = true;
      return;
    }
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    gx = t.clientX; gy = t.clientY; gt = Date.now();
    gMode = ""; gMoved = false;
  }
  function gMoveEvt(e) {
    if (!media() || !scrEl || !gMode && !e.touches.length) return;
    if (gMode === "pinch") {
      if (e.touches.length < 2 || !gPinch) return;
      e.preventDefault();
      setZoom(gZoom0 * (touchDist(e.touches) / gPinch));
      return;
    }
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - gx, dy = t.clientY - gy;
    if (!gMode) {
      if (Math.abs(dx) < 14 && Math.abs(dy) < 14) return;
      gMoved = true;
      if (Math.abs(dx) > Math.abs(dy)) {
        gMode = "seek";
        gStart = mTime();
      } else {
        gMode = t.clientX > scrEl.clientWidth / 2 ? "vol" : "bright";
        gVol0 = mVolume();
        gBright0 = bright;
      }
    }
    e.preventDefault();
    if (gMode === "seek") {
      const dur = mDur();
      if (!dur) return;
      const target = clampN(gStart + (dx / scrEl.clientWidth) * Math.min(dur, 240), 0, dur - 0.4);
      mSeek(target);
      hudShow(dx > 0 ? "⏩" : "⏪", faT(target) + " / " + faT(dur));
    } else if (gMode === "vol") {
      const v = clampN(gVol0 - dy / (scrEl.clientHeight * 0.7), 0, 1);
      setVol(v, true);
      hudShow(v === 0 ? "🔇" : "🔊", "صدا " + Math.round(v * 100) + "٪");
    } else if (gMode === "bright") {
      const b = clampN(gBright0 - dy / (scrEl.clientHeight * 0.7), 0.15, 1);
      setBright(b);
      hudShow("☀", "نور " + Math.round((b - 0.15) / 0.85 * 100) + "٪");
    }
  }
  function gEndEvt(e) {
    if (!media()) return;
    if (gMode === "pinch") { gMode = ""; gMoved = false; return; }
    if (!gMoved && Date.now() - gt < 320 && (!e.touches || e.touches.length === 0)) {
      if (uiEl) {
        uiEl.classList.toggle("hid");
        clearTimeout(uiTimer);
        if (!uiEl.classList.contains("hid")) wakeUI();
      }
      if (!PV && MPEL) {
        // mkv: hide or show the player's own control bar
        if (MPEL.hasAttribute("controls")) MPEL.removeAttribute("controls");
        else MPEL.setAttribute("controls", "");
      }
    } else if (gMode === "seek") {
      tickT();
      wakeUI();
    } else if (gMode) {
      wakeUI();
    }
    gMode = ""; gMoved = false;
  }
  if (scrEl) {
    // capture phase: the mkv player keeps its controls in a shadow tree
    scrEl.addEventListener("touchstart", gStartEvt, { passive: true, capture: true });
    scrEl.addEventListener("touchmove", gMoveEvt, { passive: false, capture: true });
    scrEl.addEventListener("touchend", gEndEvt, { passive: true, capture: true });
    scrEl.addEventListener("touchcancel", gEndEvt, { passive: true, capture: true });
    scrEl.addEventListener("click", (e) => {
      if (e.pointerType === "touch") return;
      if (e.target.tagName === "VIDEO" || e.target.tagName === "MOVI-PLAYER") gEndEvt({ touches: [] });
    });
  }

  if (videoUrl) mountVideo(videoUrl);
})();
