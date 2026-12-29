(() => {
  "use strict";

  const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const IS_APPLE_WEBKIT = IS_IOS || (/AppleWebKit/.test(navigator.userAgent) &&
    !/Chrome|Chromium|Edg|Android|OPR/i.test(navigator.userAgent));
  if (IS_IOS) {
    document.documentElement.classList.add("ios");
    if (document.body) document.body.classList.add("ios");
  }

  const params = new URLSearchParams(location.search);
  const rawVideoUrl = params.get("u") || "";
  let videoUrl = rawVideoUrl && safeHttpUrl(rawVideoUrl);
  const itemIndex = params.has("i") ? Number(params.get("i")) : NaN;
  const label = params.get("title") || "";
  const seasonParam = params.get("s") || "";
  const episodeParam = params.get("e") || "";
  // "s" carries the season number; only use it as a subtitle when it is a real URL.
  const sParam = params.get("s") || "";
  const rawSubtitleUrl = params.get("sub") || (/^https?:\/\//i.test(sParam) ? sParam : "");
  let resumeAt = Number(params.get("at"));
  if (!(resumeAt > 0)) resumeAt = 0;
  const subtitleUrl = rawSubtitleUrl ? safeHttpUrl(rawSubtitleUrl) : "";

  const $ = (s) => document.querySelector(s);
  const hasNative = () => !!(window.Android && typeof window.Android.playVideo === "function");
  let PV = null;       // Native HTMLVideoElement
  let MP = null;       // MoviElement (MKV / other browser-incompatible formats)
  let MPEL = null;
  let uiTimer = null;
  let moviLoadPromise = null;
  let loadGeneration = 0;
  let selectedMoviSubtitle = "off";
  let HLS = null;

  function safeHttpUrl(value) {
    try {
      const u = new URL(String(value || ""), location.href);
      return (u.protocol === "https:" || u.protocol === "http:") ? u.href : "";
    } catch (_) {
      return "";
    }
  }

  function fileExtension(url) {
    try {
      const p = new URL(url).pathname.toLowerCase();
      const m = p.match(/\.([a-z0-9]+)$/);
      return m ? m[1] : "";
    } catch (_) { return ""; }
  }

  function needsMovi(url) {
    const ext = fileExtension(url);
    // HLS plays in the native video element on iPhone/Safari and with hls.js elsewhere.
    if (ext === "m3u8") return false;
    return ["mkv", "avi", "ts", "mpd", "flv", "wmv"].includes(ext) ||
      (subtitleUrl && fileExtension(subtitleUrl) === "srt");
  }

  function media() { return PV || MP; }

  function mDur() {
    const m = media();
    let d = m ? Number(m.duration) : 0;
    if ((!Number.isFinite(d) || d <= 0) && MP && MP.player && typeof MP.player.getDuration === "function") {
      d = Number(MP.player.getDuration());
    }
    return Number.isFinite(d) && d > 0 ? d : 0;
  }

  function mTime() {
    const m = media();
    let t = m ? Number(m.currentTime) : 0;
    if ((!Number.isFinite(t) || t < 0) && MP && MP.player && typeof MP.player.getCurrentTime === "function") {
      t = Number(MP.player.getCurrentTime());
    }
    return Number.isFinite(t) && t > 0 ? t : 0;
  }

  function mVolume() {
    const m = media();
    return m ? (m.muted ? 0 : Math.max(0, Math.min(1, Number(m.volume) || 0))) : 1;
  }

  function mPaused() {
    const m = media();
    if (!m) return true;
    if (MP && m === MP) {
      if (!MP.player || typeof MP.player.getState !== "function") return true;
      return MP.player.getState() !== "playing";
    }
    return typeof m.paused === "boolean" ? m.paused : true;
  }

  function mSeek(seconds) {
    const m = media();
    if (!m) return;
    const d = mDur();
    const target = Math.max(0, d ? Math.min(d, Number(seconds) || 0) : (Number(seconds) || 0));
    try { m.currentTime = target; }
    catch (_) {
      try { if (MP && MP.player && MP.player.seek) MP.player.seek(target); } catch (__) {}
    }
  }

  function mToggle() {
    const m = media();
    if (!m) return;
    try {
      if (mPaused() || m.ended) {
        showTapPlay(false);
        const p = m.play();
        if (p && typeof p.catch === "function") p.catch(onPlayRejected);
      } else {
        m.pause();
      }
    } catch (e) { onPlayRejected(e); }
  }

  // iPhone blocks unmuted autoplay until a tap. Show one large play button
  // instead of an error with extra buttons.
  function showTapPlay(show) {
    const button = $("#tapPlay");
    if (button) button.hidden = !show;
  }

  function onPlayRejected(error) {
    if (!error || error.name === "AbortError") return;
    if (error.name === "NotAllowedError" || /gesture|not allowed|interact/i.test(String(error.message || ""))) {
      showTapPlay(true);
      return;
    }
    showMsg("پخش ویدئو شروع نشد. " + errorText(error), { retry: true, external: !IS_IOS });
    setPlayIcon("paused");
  }

  function startPlayback(element) {
    if (!element || element !== media()) return;
    applyResume(element);
    let result;
    try { result = element.play(); }
    catch (error) { onPlayRejected(error); return; }
    if (result && typeof result.catch === "function") result.catch(onPlayRejected);
  }

  // start a video at the saved position, at most once
  function applyResume(player) {
    if (!(resumeAt > 0) || !player) return;
    const at = resumeAt;
    resumeAt = 0;
    const d = Number(player.duration) || 0;
    const target = d > 3 ? Math.min(at, d - 2) : at;
    try { player.currentTime = target; } catch (_) {
      try { if (MP && MP.player && MP.player.seek) MP.player.seek(target); } catch (__) {}
    }
  }

  const pTitle = $("#pTitle");
  if (pTitle) {
    if (label) pTitle.textContent = label;
    else if (!Number.isNaN(itemIndex) && window.LIB_INDEX && window.LIB_INDEX[itemIndex]) pTitle.textContent = window.LIB_INDEX[itemIndex][0];
    else pTitle.textContent = "پخش";
  }

  const VOLK = "zc_vol", MUTEK = "zc_mute";
  function savedVol() {
    try {
      const s = localStorage.getItem(VOLK);
      if (s !== null) {
        const n = parseFloat(s);
        return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
      }
    } catch (_) {}
    return 1;
  }
  function savedMute() { try { return localStorage.getItem(MUTEK) === "1"; } catch (_) { return false; } }

  function syncVolUI() {
    const slider = $("#pVol");
    const mute = $("#pMute");
    if (!slider) return;
    const m = media();
    const value = m ? (m.muted ? 0 : Number(m.volume) || 0) : savedVol();
    const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
    slider.value = String(pct);
    slider.style.backgroundSize = pct + "% 100%";
    slider.disabled = !m;
    if (mute) {
      const off = m ? (m.muted || pct === 0) : (savedMute() || pct === 0);
      mute.textContent = off ? "🔇" : pct < 55 ? "🔉" : "🔊";
    }
  }

  function applyVol(m) {
    if (m) {
      try { m.volume = savedVol(); } catch (_) {}
      try { m.muted = savedMute(); } catch (_) {}
    }
    syncVolUI();
  }

  function setVol(value, unmute) {
    const m = media();
    if (!m) return;
    const v = Math.max(0, Math.min(1, Number(value) || 0));
    try { m.volume = v; } catch (_) {}
    if (unmute) { try { m.muted = false; } catch (_) {} }
    try { localStorage.setItem(VOLK, String(v)); } catch (_) {}
    syncVolUI();
  }

  function toggleMute() {
    const m = media();
    if (!m) return;
    try { m.muted = !m.muted; } catch (_) {}
    try { localStorage.setItem(MUTEK, m.muted ? "1" : "0"); } catch (_) {}
    syncVolUI();
  }

  function faT(seconds) {
    let s = Number(seconds);
    if (!Number.isFinite(s) || s < 0) s = 0;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = Math.floor(s % 60);
    return h ? h + ":" + String(m).padStart(2, "0") + ":" + String(r).padStart(2, "0") : m + ":" + String(r).padStart(2, "0");
  }

  function tickT() {
    const duration = mDur();
    const current = mTime();
    const seek = $("#pSeek");
    const time = $("#pTime");
    if (seek) {
      const pct = duration ? Math.max(0, Math.min(100, current / duration * 100)) : 0;
      seek.value = String(pct);
      seek.style.backgroundSize = pct + "% 8px, 100% 8px";
      seek.disabled = !duration;
    }
    if (time) time.textContent = faT(current) + " / " + (duration ? faT(duration) : "--:--");
  }

  function setPlayIcon(state) {
    const button = $("#pPlay");
    if (!button) return;
    button.textContent = state === "ended" ? "↻" : state === "playing" ? "⏸" : "▶";
  }

  function showMsg(message, options) {
    const box = $("#pmsg");
    const text = $("#pmsgText");
    const retry = $("#pRetry");
    const external = $("#pExternal");
    const opts = options || {};
    if (!box || !text) return;
    text.textContent = String(message || "");
    if (retry) retry.hidden = !opts.retry;
    if (external) external.hidden = !opts.external || IS_IOS;
    box.hidden = false;
    box.classList.add("on");
  }

  function hideMsg() {
    const box = $("#pmsg");
    if (box) { box.hidden = true; box.classList.remove("on"); }
  }

  function errorText(error) {
    const detail = error && error.detail ? error.detail : error;
    const msg = detail && (detail.message || detail.title || detail.error);
    return msg ? String(msg) : "خطای نامشخص در دریافت یا رمزگشایی فایل.";
  }

  function showPlaybackError(error, canRetry) {
    retrySource();
    const detail = error && error.detail ? error.detail : error;
    const extra = errorText(detail);
    showMsg("پخش ویدئو ناموفق بود. ممکن است فرمت، کدک یا دسترسی سرور با پلیر سازگار نباشد. " + extra,
      { retry: canRetry !== false, external: true });
    setPlayIcon("paused");
  }

  function refreshSubtitleMenu(element, autoSelect) {
    const select = $("#pSub");
    if (!select || !element) return;

    // MoviElement: its core player is available after loadeddata.
    if (element === MPEL) {
      const core = element.player;
      if (!core || typeof core.getSubtitleTracks !== "function") return;
      let tracks = [];
      try { tracks = core.getSubtitleTracks() || []; } catch (_) { tracks = []; }
      select.textContent = "";
      const off = document.createElement("option");
      off.value = "off";
      off.textContent = "زیرنویس: خاموش";
      select.appendChild(off);
      tracks.forEach((track, index) => {
        const option = document.createElement("option");
        option.value = String(track.id != null ? track.id : index);
        option.textContent = track.label || track.name || track.language || track.lang || ("زیرنویس " + (index + 1));
        option.dataset.language = String(track.language || track.lang || "");
        select.appendChild(option);
      });
      select.hidden = tracks.length === 0;
      if (!tracks.length) return;

      const persian = tracks.find((track) => /^(per|fas|fa)([-_]|$)/i.test(String(track.language || track.lang || "")) ||
        /persian|farsi|فارسی/i.test(String(track.label || track.name || "")));
      const chosen = persian || tracks[0];
      if (autoSelect && chosen && typeof core.selectSubtitleTrack === "function") {
        const chosenId = chosen.id != null ? chosen.id : tracks.indexOf(chosen);
        selectedMoviSubtitle = String(chosenId);
        select.value = selectedMoviSubtitle;
        Promise.resolve(core.selectSubtitleTrack(chosenId)).catch(() => {});
      } else if (selectedMoviSubtitle !== "off" && Array.from(select.options).some((option) => option.value === selectedMoviSubtitle)) {
        select.value = selectedMoviSubtitle;
      }
      return;
    }

    // Native HTMLVideoElement text tracks (normally external WebVTT).
    const list = element.textTracks ? Array.from(element.textTracks) : [];
    select.textContent = "";
    const off = document.createElement("option");
    off.value = "off";
    off.textContent = "زیرنویس: خاموش";
    select.appendChild(off);
    list.forEach((track, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = track.label || track.language || ("زیرنویس " + (index + 1));
      select.appendChild(option);
    });
    select.hidden = list.length === 0;
    const active = list.findIndex((track) => track.mode === "showing");
    select.value = active >= 0 ? String(active) : "off";
  }

  function selectSubtitle(value) {
    if (MP && MP.player && typeof MP.player.selectSubtitleTrack === "function") {
      selectedMoviSubtitle = value === "off" ? "off" : String(value);
      const id = value === "off" ? null : Number(value);
      Promise.resolve(MP.player.selectSubtitleTrack(id)).catch((e) => showMsg("تغییر زیرنویس انجام نشد: " + errorText(e), { external: true }));
      return;
    }
    if (PV && PV.textTracks) {
      Array.from(PV.textTracks).forEach((track, index) => {
        track.mode = value !== "off" && String(index) === String(value) ? "showing" : "disabled";
      });
    }
  }

  function bindMedia(element, isMovi) {
    const on = (name, fn) => element.addEventListener(name, fn);
    on("loadstart", () => showMsg("در حال اتصال به سرور و بارگذاری ویدئو…"));
    on("loadedmetadata", () => { tickT(); refreshSubtitleMenu(element, false); });
    on("loadeddata", () => {
      applySpeed();
      applyCaptions();
      hideMsg();
      tickT();
      if (isMovi) refreshSubtitleMenu(element, true);
      else refreshSubtitleMenu(element, false);
    });
    on("canplay", () => { tickT(); });
    on("durationchange", tickT);
    on("timeupdate", tickT);
    on("seeking", tickT);
    on("seeked", tickT);
    on("playing", () => { hideMsg(); showTapPlay(false); setPlayIcon("playing"); wakeUI(); });
    on("play", () => { cancelNext(); showTapPlay(false); setPlayIcon("playing"); });
    on("pause", () => { setPlayIcon("paused"); wakeUI(); });
    on("ended", () => { finished(); setPlayIcon("ended"); tickT(); wakeUI(); });
    on("volumechange", syncVolUI);
    on("waiting", () => showMsg("ویدئو در حال بارگذاری ادامهٔ فایل است…"));
    on("stalled", () => showMsg("دریافت ویدئو متوقف شده؛ اتصال یا دسترسی سرور را بررسی می‌کنیم…", { external: true }));
    on("error", (event) => showPlaybackError(event, true));
    on("errordisplay", (event) => {
      retrySource();
      const detail = event && event.detail ? event.detail : {};
      const msg = [detail.title, detail.message].filter(Boolean).join(" — ") || "پلیر نتوانست این فایل را رمزگشایی کند.";
      showMsg(msg, { retry: !!detail.canTrySoftware || isMovi, external: true });
    });
    on("trackschange", () => refreshSubtitleMenu(element, isMovi));
    on("subtitletrackchange", () => refreshSubtitleMenu(element, false));
    on("filerevoked", () => showMsg("دسترسی مرورگر به فایل در پس‌زمینه قطع شد. صفحه را دوباره باز کنید یا با پلیر خارجی ادامه دهید.", { external: true }));
    on("statechange", (event) => {
      const state = event && event.detail;
      if (state === "playing") { hideMsg(); setPlayIcon("playing"); }
      else if (state === "paused" || state === "ready") setPlayIcon("paused");
      else if (state === "ended") { setPlayIcon("ended"); finished(); }
      else if (state === "buffering") showMsg("در حال بارگذاری…");
      else if (state === "error") showPlaybackError(new Error("خطای رمزگشایی یا دریافت فایل"), isMovi);
    });
  }

  function closeOldVideo() {
    loadGeneration++;
    showTapPlay(false);
    if (HLS) { try { HLS.destroy(); } catch (_) {} HLS = null; }
    const scr = $("#pscr");
    if (!scr) return;
    const old = scr.querySelector("video, movi-player");
    if (old) {
      try { if (typeof old.pause === "function") old.pause(); } catch (_) {}
      try { if (old.tagName === "MOVI-PLAYER") old.src = null; else old.removeAttribute("src"); } catch (_) {}
      try { if (typeof old.load === "function") old.load(); } catch (_) {}
      old.remove();
    }
    PV = null;
    MP = null;
    MPEL = null;
    const player = $("#player");
    if (player) player.classList.remove("mkv");
    const sub = $("#pSub");
    if (sub) { sub.hidden = true; sub.textContent = ""; }
  }

  function loadMoviElement() {
    if (window.customElements && customElements.get("movi-player")) return Promise.resolve();
    if (moviLoadPromise) return moviLoadPromise;
    moviLoadPromise = new Promise((resolve, reject) => {
      if (!window.customElements) { reject(new Error("مرورگر از Web Components پشتیبانی نمی‌کند.")); return; }
      const script = document.createElement("script");
      script.type = "module";
      script.src = "https://cdn.jsdelivr.net/npm/movi-player@0.4.1/dist/element.js";
      let done = false;
      const timer = setTimeout(() => finish(new Error("بارگذاری موتور پخش MKV بیش از حد طول کشید.")), 22000);
      function finish(error) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve();
      }
      script.onload = () => customElements.whenDefined("movi-player").then(() => finish(), finish);
      script.onerror = () => finish(new Error("دریافت کتابخانهٔ پخش MKV از CDN ناموفق بود."));
      document.head.appendChild(script);
    }).catch((error) => {
      moviLoadPromise = null;
      throw error;
    });
    return moviLoadPromise;
  }

  function mimeFor(url) {
    const ext = fileExtension(url);
    return ({ mkv: "video/x-matroska", mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", ts: "video/mp2t", mpd: "application/dash+xml", m3u8: "application/vnd.apple.mpegurl" })[ext] || "application/octet-stream";
  }

  async function mountMovi(src, software) {
    closeOldVideo();
    const generation = loadGeneration;
    PV = null;
      const scr = $("#pscr");
    const ui = $("#pui");
    const player = $("#player");
    if (!scr || !player) return;
    if (ui) ui.style.display = "";
    player.classList.add("mkv", "on");

    const element = document.createElement("movi-player");
    element.setAttribute("noerrorscreen", "");
    element.setAttribute("nohotkeys", "");
    element.setAttribute("playsinline", "");
    element.setAttribute("themecolor", "#ffb020");
    element.setAttribute("persist", "volume speed subtitlelang audiolang");
    if (software || (IS_IOS && !("VideoDecoder" in window && "AudioDecoder" in window))) {
      element.setAttribute("sw", "");
    }
    element.style.display = "block";
    element.style.width = "100%";
    element.style.height = "100%";
    element.style.minHeight = "0";
    scr.appendChild(element);
    MPEL = element;
    MP = element;
    bindMedia(element, true);
    showMsg("در حال آماده‌سازی موتور پخش ویدئو…");

    try {
      await loadMoviElement();
      if (generation !== loadGeneration || !element.isConnected) return;
      applyVol(element);
      applyZoom();

      if (subtitleUrl) {
        const subtitleFormat = fileExtension(subtitleUrl) === "srt" ? "srt" : "vtt";
        element.source({
          video: { src, type: mimeFor(src) },
          subtitles: [{ src: subtitleUrl, lang: "fa", label: "زیرنویس فارسی", format: subtitleFormat }]
        });
      } else {
        element.src = src;
      }

      const tryPlay = () => {
        if (generation !== loadGeneration || !element.isConnected) return;
        startPlayback(element);
      };
      element.addEventListener("canplay", tryPlay, { once: true });
      // Some mobile WebViews dispatch canplay before the listener is attached to a very fast source.
      if (element.readyState >= 3) tryPlay();
    } catch (error) {
      if (generation !== loadGeneration) return;
      showMsg("موتور پخش این فایل بارگذاری نشد. اتصال اینترنت یا دسترسی به CDN را بررسی کنید. " + errorText(error),
        { retry: true, external: true });
    }
  }

  let hlsLibrary = null;
  function loadHlsJs() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (!hlsLibrary) hlsLibrary = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "hls-1.6.15.min.js";
      script.onload = () => window.Hls ? resolve(window.Hls) : reject(new Error("HLS unavailable"));
      script.onerror = () => { hlsLibrary = null; reject(new Error("HLS unavailable")); };
      document.head.append(script);
    });
    return hlsLibrary;
  }

  function mountNativeVideo(src) {
    closeOldVideo();
    const scr = $("#pscr");
    const ui = $("#pui");
    const player = $("#player");
    if (!scr || !player) return;
    if (ui) ui.style.display = "";
    const video = document.createElement("video");
    video.playsInline = true;
    video.autoplay = false;
    video.preload = "auto";
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.setAttribute("disablepictureinpicture", "");
    video.setAttribute("controlslist", "nodownload noplaybackrate noremoteplayback");
    video.controls = false;

    if (subtitleUrl && fileExtension(subtitleUrl) === "vtt") {
      const track = document.createElement("track");
      track.kind = "subtitles";
      track.label = "زیرنویس فارسی";
      track.srclang = "fa";
      track.src = subtitleUrl;
      track.default = true;
      video.appendChild(track);
    }

    PV = video;
    bindMedia(video, false);
    scr.appendChild(video);
    player.classList.add("on");
    applyVol(video);
    applyZoom();
    wakeUI();
    const attemptPlay = () => { if (video === PV) startPlayback(video); };
    video.addEventListener("loadeddata", attemptPlay, { once: true });
    video.addEventListener("canplay", attemptPlay, { once: true });

    if (fileExtension(src) === "m3u8") {
      const nativeHls = video.canPlayType("application/vnd.apple.mpegurl");
      if (nativeHls && IS_APPLE_WEBKIT) {
        video.src = src;
        video.load();
        return;
      }
      if (window.MediaSource || window.ManagedMediaSource) {
        loadHlsJs().then((Hls) => {
          if (video !== PV) return;
          if (!Hls || !Hls.isSupported()) { video.src = src; video.load(); return; }
          HLS = new Hls({ enableWorker: true });
          HLS.on(Hls.Events.ERROR, (_, data) => {
            if (!data || !data.fatal || video !== PV) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) HLS.startLoad();
            else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) HLS.recoverMediaError();
            else showPlaybackError(data, false);
          });
          HLS.loadSource(src);
          HLS.attachMedia(video);
        }).catch(() => {
          if (video !== PV) return;
          video.src = src;
          video.load();
        });
        return;
      }
      video.src = src;
      video.load();
      return;
    }
    video.src = src;
    video.load();
  }

  function mountVideo(src) {
    if (needsMovi(src)) mountMovi(src, false);
    else mountNativeVideo(src);
  }

  function togglePlay() { mToggle(); }
  function skip(seconds) {
    const duration = mDur();
    if (!duration) return;
    mSeek(Math.max(0, Math.min(duration, mTime() + seconds)));
    wakeUI();
    tickT();
  }

  function wakeUI() {
    const ui = $("#pui");
    if (!ui) return;
    ui.classList.remove("hid");
    clearTimeout(uiTimer);
    uiTimer = setTimeout(() => {
      if (media() && !mPaused()) ui.classList.add("hid");
    }, 3200);
  }

  function openExternalPlayer() {
    if (!videoUrl) return;
    try {
      if (hasNative()) {
        const sub = subtitleUrl;
        if (sub && typeof window.Android.playVideoWithSub === "function") {
          window.Android.playVideoWithSub(videoUrl, sub);
        } else {
          window.Android.playVideo(videoUrl);
        }
      } else {
        window.open(videoUrl, "_blank", "noopener,noreferrer");
      }
    } catch (_) {
      showMsg("باز کردن پلیر خارجی ناموفق بود. لینک مستقیم را کپی کنید.", { external: false });
    }
  }

  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function toggleFull() {
    // On iPhone the watch page already fills the whole screen. The native
    // fullscreen player adds iOS buttons, so keep the clean in-page player.
    if (IS_IOS) return;
    const element = $("#player");
    const v = PV;
    if (fsElement()) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) exit.call(document);
      return;
    }
    const req = element && (element.requestFullscreen || element.webkitRequestFullscreen);
    if (req) {
      const result = req.call(element);
      if (result && result.catch) result.catch(() => {
        if (v && v.webkitEnterFullscreen) v.webkitEnterFullscreen();
      });
      return;
    }
    if (v && v.webkitEnterFullscreen) v.webkitEnterFullscreen();
  }

  function closePlayer() {
    closeOldVideo();
    if (fsElement()) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) exit.call(document);
    }
    const player = $("#player");
    if (player) player.classList.remove("on");
    if (params.get("from") === "app") history.back();
    else if (!Number.isNaN(itemIndex)) location.href = "details.html?i=" + itemIndex;
    else history.back();
  }

  // Main control bar.
  const pPlay = $("#pPlay"); if (pPlay) pPlay.onclick = togglePlay;
  const pB10 = $("#pB10"); if (pB10) pB10.onclick = () => skip(-10);
  const pF10 = $("#pF10"); if (pF10) pF10.onclick = () => skip(10);
  const pSeek = $("#pSeek");
  if (pSeek) {
    pSeek.oninput = () => {
      const duration = mDur();
      if (!duration) return;
      const preview = Number(pSeek.value) / 100 * duration;
      const time = $("#pTime");
      if (time) time.textContent = faT(preview) + " / " + faT(duration);
    };
    pSeek.onchange = () => {
      const duration = mDur();
      if (duration) mSeek(Number(pSeek.value) / 100 * duration);
      wakeUI();
    };
  }
  const pVol = $("#pVol"); if (pVol) pVol.oninput = () => setVol(Number(pVol.value) / 100, true);
  const pMute = $("#pMute"); if (pMute) pMute.onclick = toggleMute;
  const pFull = $("#pFull"); if (pFull) pFull.onclick = toggleFull;
  const pClose = $("#pClose"); if (pClose) pClose.onclick = closePlayer;
  const pPip = $("#pPip");
  if (pPip) pPip.onclick = async () => {
    const m = media();
    try {
      if (PV && document.pictureInPictureEnabled && PV.requestPictureInPicture) {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await PV.requestPictureInPicture();
      } else if (MP && typeof MP.requestPictureInPicture === "function") {
        await MP.requestPictureInPicture();
      } else {
        showMsg("تصویر در تصویر برای این نوع پلیر یا مرورگر پشتیبانی نمی‌شود.", { external: true });
      }
    } catch (error) { showMsg("فعال‌سازی تصویر در تصویر ناموفق بود: " + errorText(error)); }
  };
  const pVlc = $("#pVlc");
  if (pVlc) {
    pVlc.hidden = hasNative() || IS_IOS;
    pVlc.onclick = openExternalPlayer;
  }
  if (IS_IOS && pPip) pPip.hidden = true;
  const tapPlayButton = $("#tapPlay");
  if (tapPlayButton) tapPlayButton.onclick = () => {
    showTapPlay(false);
    const m = media();
    if (m) startPlayback(m);
  };
  ["gesturestart", "gesturechange"].forEach((name) => {
    document.addEventListener(name, (event) => event.preventDefault(), { passive: false });
  });
  const pNative = $("#pnative");
  if (pNative) {
    pNative.hidden = !hasNative();
    pNative.onclick = openExternalPlayer;
  }
  const pSub = $("#pSub");
  if (pSub) pSub.onchange = () => selectSubtitle(pSub.value);
  const pRetry = $("#pRetry");
  if (pRetry) pRetry.onclick = () => {
    mountMovi(videoUrl, true);
  };
  const pExternal = $("#pExternal");
  if (pExternal) pExternal.onclick = openExternalPlayer;

  ["mousemove", "touchstart"].forEach((eventName) => {
    const player = $("#player");
    if (player) player.addEventListener(eventName, wakeUI, { passive: true });
  });

  document.addEventListener("keydown", (event) => {
    const player = $("#player");
    if (!player || !player.classList.contains("on") || player.classList.contains("locked")) return;
    wakeUI();
    if (!media()) return;
    const target = event.target;
    const tag = target && target.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (tag === "BUTTON" && (event.key === "Enter" || event.key === " ")) return;
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); togglePlay(); }
    else if (event.key === "ArrowLeft") { event.preventDefault(); skip(-10); }
    else if (event.key === "ArrowRight") { event.preventDefault(); skip(10); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setVol(mVolume() + 0.1, true); }
    else if (event.key === "ArrowDown") { event.preventDefault(); setVol(mVolume() - 0.1, true); }
    else if (event.key === "m" || event.key === "M") toggleMute();
    else if (event.key === "f" || event.key === "F") toggleFull();
    else if (event.key === "Home") { event.preventDefault(); mSeek(0); }
    else if (event.key === "End") { event.preventDefault(); mSeek(Math.max(0, mDur() - 1)); }
  });

  // Gestures: horizontal swipe seeks; vertical swipe controls volume/brightness; pinch zooms.
  const clampN = (v, min, max) => Math.max(min, Math.min(max, v));
  const ZKEY = "zc_zoom", BKEY = "zc_bright";
  let zoom = 1, bright = 1;
  try { zoom = clampN(parseFloat(localStorage.getItem(ZKEY)) || 1, 1, 3); } catch (_) {}
  try { bright = clampN(parseFloat(localStorage.getItem(BKEY)) || 1, 0.15, 1); } catch (_) {}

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
    const element = PV || MPEL;
    if (!element) return;
    element.style.transform = zoom === 1 ? "" : "scale(" + zoom + ")";
  }
  function setZoom(value) {
    zoom = clampN(value, 1, 3);
    try { localStorage.setItem(ZKEY, String(zoom)); } catch (_) {}
    applyZoom();
    hudShow("🔍", "اندازه " + zoom.toFixed(1) + "×");
  }
  function applyBright() {
    if (gdim) gdim.style.opacity = String(Math.round((1 - bright) * 100) / 100);
  }
  function setBright(value) {
    bright = clampN(value, 0.15, 1);
    try { localStorage.setItem(BKEY, String(bright)); } catch (_) {}
    applyBright();
  }
  const zoomBtn = $("#pZoom");
  if (zoomBtn) zoomBtn.onclick = () => {
    const steps = [1, 1.5, 2, 3];
    setZoom(steps.find((step) => step > zoom + 0.01) || 1);
    wakeUI();
  };
  applyBright();

  const scrEl = $("#pscr");
  const uiEl = $("#pui");
  let gx = 0, gy = 0, gt = 0, gMode = "", gStart = 0, gVol0 = 1, gBright0 = 1, gMoved = false, gPinch = 0, gZoom0 = 1;
  const touchDist = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

  function gStartEvt(event) {
    if (!media() || !scrEl) return;
    if (event.touches.length === 2) {
      gMode = "pinch";
      gPinch = touchDist(event.touches);
      gZoom0 = zoom;
      gMoved = true;
      return;
    }
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    gx = touch.clientX; gy = touch.clientY; gt = Date.now();
    gMode = ""; gMoved = false;
  }

  function gMoveEvt(event) {
    if (!media() || !scrEl || (!gMode && !event.touches.length)) return;
    if (gMode === "pinch") {
      if (event.touches.length < 2 || !gPinch) return;
      event.preventDefault();
      setZoom(gZoom0 * (touchDist(event.touches) / gPinch));
      return;
    }
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - gx, dy = touch.clientY - gy;
    if (!gMode) {
      if (Math.abs(dx) < 14 && Math.abs(dy) < 14) return;
      gMoved = true;
      if (Math.abs(dx) > Math.abs(dy)) {
        gMode = "seek";
        gStart = mTime();
      } else {
        gMode = touch.clientX > scrEl.clientWidth / 2 ? "vol" : "bright";
        gVol0 = mVolume();
        gBright0 = bright;
      }
    }
    event.preventDefault();
    if (gMode === "seek") {
      const duration = mDur();
      if (!duration) return;
      const target = clampN(gStart + (dx / scrEl.clientWidth) * Math.min(duration, 240), 0, duration);
      mSeek(target);
      hudShow(dx > 0 ? "⏩" : "⏪", faT(target) + " / " + faT(duration));
    } else if (gMode === "vol") {
      const value = clampN(gVol0 - dy / (scrEl.clientHeight * 0.7), 0, 1);
      setVol(value, true);
      hudShow(value === 0 ? "🔇" : "🔊", "صدا " + Math.round(value * 100) + "٪");
    } else if (gMode === "bright") {
      const value = clampN(gBright0 - dy / (scrEl.clientHeight * 0.7), 0.15, 1);
      setBright(value);
      hudShow("☀", "نور " + Math.round((value - 0.15) / 0.85 * 100) + "٪");
    }
  }

  function gEndEvt(event) {
    if (!media()) return;
    if (gMode === "pinch") { gMode = ""; gMoved = false; return; }
    if (!gMoved && Date.now() - gt < 320 && (!event.touches || event.touches.length === 0)) {
      if (uiEl) {
        uiEl.classList.toggle("hid");
        clearTimeout(uiTimer);
        if (!uiEl.classList.contains("hid")) wakeUI();
      }
    } else if (gMode === "seek") {
      tickT(); wakeUI();
    } else if (gMode) {
      wakeUI();
    }
    gMode = ""; gMoved = false;
  }

  if (scrEl) {
    scrEl.addEventListener("touchstart", gStartEvt, { passive: true, capture: true });
    scrEl.addEventListener("touchmove", gMoveEvt, { passive: false, capture: true });
    scrEl.addEventListener("touchend", gEndEvt, { passive: true, capture: true });
    scrEl.addEventListener("touchcancel", gEndEvt, { passive: true, capture: true });
    scrEl.addEventListener("click", (event) => {
      if (event.pointerType === "touch") return;
      if (event.target && (event.target.tagName === "VIDEO" || event.target.tagName === "MOVI-PLAYER")) gEndEvt({ touches: [] });
    });
  }

  const playerBox = $("#player");
  const count = $("#countdown");
  let nextUrl = "";
  let playing = null;
  let timer = null;
  let changing = false;
  const attempted = new Set([videoUrl]);

  async function loadVersions() {
    const row = window.LIB_INDEX[itemIndex];
    if (!row) return [];
    const shard = await LIB.loadShard(row[6]);
    const rec = shard.recs[itemIndex - shard.start];
    if (!rec) return [];
    const episodes = (rec.s || []).flatMap(([s, eps]) => eps.map(([e, links]) => ({s,e,links})));
    const cursor = episodes.findIndex(ep => ep.links.some(l => l[0] === videoUrl));
    const links = cursor < 0 ? [...(rec.dub || []), ...(rec.d || []), ...(rec.alt ? [rec.alt] : [])] : episodes[cursor].links;
    if (!links.some(l => l[0] === videoUrl)) return [];
    playing = episodes[cursor] || {s:0, e:0};
    const next = episodes[cursor+1];
    if (cursor >= 0 && next && next.s && next.e && playing.s) {
      const current = links.find(l => l[0] === videoUrl);
      const choices = next.links.filter(l => LIB.isPlayable(l[0]));
      const best = choices.find(l => l[3] === current[3] && l[1] === current[1]) ||
        choices.find(l => l[3] === current[3]) || choices[0];
      if (best) {
        nextUrl = LIB.watchUrl(best[0], row[0] + " · فصل " + next.s + " · قسمت " + next.e, itemIndex)
          + "&s=" + next.s + "&e=" + next.e;
        $("#pNext").hidden = false;
        $("#pNext").onclick = () => location.assign(nextUrl);
      }
    }
    if (rec.introEnd > 0) {
      $("#skipIntro").hidden = false;
      $("#skipIntro").onclick = () => { if (mTime() < rec.introEnd) mSeek(rec.introEnd); };
    }
    return links.filter(l => LIB.isPlayable(l[0]));
  }
  const versions = loadVersions().catch(() => []);
  async function retrySource() {
    if (changing) return;
    changing = true;
    const generation = loadGeneration;
    const links = await versions;
    // On iPhone try native MP4/HLS versions before MKV backups.
    const priority = (url) => ["mp4", "m4v", "mov", "webm", "m3u8"].includes(fileExtension(url)) ? 0 : 1;
    const ordered = IS_IOS ? [...links].sort((a, b) => priority(a[0]) - priority(b[0])) : links;
    const backup = ordered.find(l => !attempted.has(l[0]));
    if (backup && generation === loadGeneration) {
      resumeAt = mTime() || resumeAt;
      videoUrl = backup[0];
      attempted.add(videoUrl);
      const url = new URL(location.href);
      url.searchParams.set("u",videoUrl);
      history.replaceState(null, "", url);
      mountVideo(videoUrl);
    }
    changing = false;
  }

  function cancelNext() {
    clearInterval(timer);
    timer = null;
    count.hidden = true;
  }
  function finished() {
    if (timer) return;
    LIB.history.remove(videoUrl);
    if (playing) LIB.seen(itemIndex, playing.s, playing.e, true);
    if (!nextUrl) return;
    lock(false);
    let remaining = 6;
    count.hidden = false;
    count.textContent = "قسمت بعد تا ۶ ثانیه · لغو";
    timer = setInterval(() => {
      remaining--;
      if (remaining <= 0) { cancelNext(); location.assign(nextUrl); }
      else count.textContent = "قسمت بعد تا " + LIB.fa(remaining) + " ثانیه · لغو";
    }, 1000);
  }
  count.onclick = cancelNext;
  function lock(value) {
    playerBox.classList.toggle("locked", value);
    $("#unlock").hidden = !value;
    wakeUI();
  }
  $("#lock").onclick = () => lock(true);
  $("#unlock").onclick = () => lock(false);
  function applySpeed() {
    const rate = Number($("#speed").value);
    if (MP?.player?.setPlaybackRate) MP.player.setPlaybackRate(rate);
    else if (media()) media().playbackRate = rate;
  }
  $("#speed").onchange = applySpeed;
  const cueTimes = new WeakMap();
  function applyCaptions() {
    playerBox.style.setProperty("--sub-size", $("#captionSize").value + "px");
    playerBox.style.setProperty("--sub-color", $("#captionColor").value);
    const delay = Math.min(30, Math.max(-30, Number($("#delay").value) || 0));
    for (const track of Array.from(PV?.textTracks || [])) {
      for (const cue of Array.from(track.cues || [])) {
        if (!cueTimes.has(cue)) cueTimes.set(cue,[cue.startTime,cue.endTime]);
        const [start,end] = cueTimes.get(cue);
        cue.startTime = Math.max(0, start + delay);
        cue.endTime = Math.max(0, end + delay);
      }
    }
  }
  $("#captions").onclick = () => {
    $("#captionNotice").textContent = PV?.textTracks?.length ?
      "تنظیمات برای زیرنویس متنی مرورگر اعمال می‌شود." : "این نسخه زیرنویس متنی قابل ویرایش در مرورگر ندارد.";
    $("#captionPanel").showModal();
  };
  $("#captionPanel").oninput = applyCaptions;

  // remember where the user stopped, for the "continue watching" rail
  function saveWatchHistory() {
    if (!videoUrl) return;
    const at = mTime();
    const dur = mDur();
    if (!(at > 4)) return;
    // near the end: drop it from "continue watching" instead of offering the credits
    if (dur > 0 && at / dur > 0.95) {
      try { LIB.history.remove(videoUrl); } catch (_) {}
      return;
    }
    const idx = Number.isFinite(itemIndex) ? itemIndex : null;
    if (idx == null && !label) return;
    try {
      LIB.history.save({ i: idx, u: videoUrl, t: label, s: playing?.s || seasonParam, e: playing?.e || episodeParam, at, dur });
    } catch (_) {}
  }
  setInterval(saveWatchHistory, 10000);
  window.addEventListener("pagehide", saveWatchHistory);

  if (!videoUrl) {
    showMsg("لینک ویدئو معتبر نیست یا وجود ندارد.");
    if (pPlay) pPlay.disabled = true;
    return;
  }
  mountVideo(videoUrl);
  tickT();
  syncVolUI();
  window.addEventListener("pagehide", closeOldVideo, { once: true });
})();
