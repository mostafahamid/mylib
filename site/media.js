(() => {
  "use strict";
  const LIB = window.LIB;
  const fa = /[آ-ی]/;
  LIB.story = async (node, text) => {
    node.hidden = false;
    node.dir = "rtl";
    const token = node._story = Symbol();
    node.textContent = "برای این عنوان هنوز خلاصه‌ای ثبت نشده است.";
    if (!text) return;
    if (fa.test(text)) { node.textContent = text; return; }
    node.textContent = "در حال ترجمهٔ داستان…";
    const key = "story-fa:" + text;
    try {
      let translated;
      try { translated = localStorage.getItem(key); } catch {}
      if (!translated) {
        const query = new URLSearchParams({client:"gtx",sl:"auto",tl:"fa",dt:"t",q:text});
        const response = await fetch("https://translate.googleapis.com/translate_a/single?" + query,
          {signal:AbortSignal.timeout(9000), referrerPolicy:"no-referrer",credentials:"omit"});
        if (!response.ok) throw Error();
        translated = (await response.json())[0].map(part => part[0]).join("");
        if (!fa.test(translated)) throw Error();
        try { localStorage.setItem(key, translated); } catch {}
      }
      if (node._story === token) node.textContent = translated;
    } catch {
      if (node._story !== token) return;
      const retry = document.createElement("button");
      retry.className = "media-button";
      retry.textContent = "تلاش دوباره برای ترجمهٔ فارسی";
      retry.onclick = () => LIB.story(node,text);
      node.replaceChildren(retry);
    }
  };

  const pending = new Map();
  const queue = [];
  let busy = 0;
  function pump() {
    while (busy < 4 && queue.length) {
      const job = queue.shift();
      busy++;
      job().finally(() => { busy--; pump(); });
    }
  }
  async function bytesFor(url, index) {
    const key = "file-bytes:" + url;
    try {
      const item = JSON.parse(localStorage.getItem(key));
      if (item?.expires > Date.now()) return item.bytes;
    } catch {}
    if (!pending.has(url)) {
      const request = new Promise(resolve => queue.push(async () => {
        let bytes = null;
        try {
          const res = await fetch("/api/size", {method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({index,shard:window.LIB_INDEX[index][6],url}),signal:AbortSignal.timeout(14000)});
          if (res.ok) bytes = (await res.json()).bytes;
        } catch {}
        if (!bytes && /^https:\/\//i.test(url)) {
          try {
            const r = await fetch(url,{method:"HEAD",credentials:"omit",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(12000)});
            if (r.status === 200 && /^(video\/|application\/octet-stream)/i.test(r.headers.get("content-type")))
              bytes = Number(r.headers.get("content-length"));
          } catch {}
        }
        if (!(Number.isSafeInteger(bytes) && bytes > 0)) bytes = null;
        try { localStorage.setItem(key,JSON.stringify({bytes,expires:Date.now()+(bytes ? 86400000 : 300000)})); } catch {}
        resolve(bytes);
      }));
      pending.set(url,request);
      request.finally(() => pending.delete(url));
      pump();
    }
    return pending.get(url);
  }
  function formatBytes(bytes) {
    if (!bytes) return "حجم نامشخص";
    return bytes >= 1e9 ? LIB.fa(bytes / 1e9,2) + " گیگابایت" : LIB.fa(bytes / 1e6,1) + " مگابایت";
  }

  // Query one version at a time on demand. A partial sum is never a full season.
  LIB.seriesSize = (index, seasons) => {
    const panel = document.createElement("details");
    panel.className = "series-size";
    const heading = document.createElement("summary");
    heading.textContent = "محاسبهٔ حجم سریال بر اساس کیفیت";
    const scope = document.createElement("select");
    scope.setAttribute("aria-label","محدودهٔ محاسبه");
    scope.add(new Option("همهٔ فصل‌ها","all"));
    for (const [n] of seasons) scope.add(new Option(n ? "فصل " + LIB.fa(n) : "بدون شمارهٔ فصل", n));
    const version = document.createElement("select");
    version.setAttribute("aria-label","کیفیت برای محاسبهٔ حجم");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "media-button";
    button.textContent = "محاسبهٔ حجم";
    const result = document.createElement("output");
    let generation = 0;
    let episodes;
    const reset = () => {
      generation++;
      result.textContent = "";
      button.disabled = !version.options.length;
    };
    scope.onchange = () => {
      episodes = seasons.filter(([n]) => scope.value === "all" || String(n) === scope.value)
        .flatMap(([,eps]) => eps.map(([,links]) => links));
      const kinds = new Set(episodes.flatMap(links => links.map((l,i) => LIB.episodeLabel(l,i))));
      version.replaceChildren(...Array.from(kinds, kind => new Option(kind,kind)));
      reset();
    };
    version.onchange = reset;
    scope.onchange();
    button.onclick = async () => {
      const ticket = ++generation;
      const selected = episodes.map(links => links.find((l,i) => LIB.episodeLabel(l,i) === version.value));
      button.disabled = true;
      let sum = 0, found = 0;
      for (let start = 0; start < selected.length; start += 4) {
        const next = selected.slice(start,start+4);
        const values = await Promise.all(next.map(link => link && bytesFor(link[0],index)));
        if (ticket !== generation || !panel.isConnected || !panel.open) return;
        for (const value of values) if (value) { sum += value; found++; }
        result.textContent = "بررسی " + LIB.fa(start + next.length) + " از " + LIB.fa(selected.length);
      }
      result.textContent = found === selected.length ? "حجم کل " + formatBytes(sum) :
        "حجم ناقص · " + LIB.fa(found) + " از " + LIB.fa(selected.length) + " قسمت · " + formatBytes(sum);
      button.disabled = false;
    };
    panel.ontoggle = () => { if (!panel.open) reset(); };
    panel.append(heading,scope,version,button,result);
    return panel;
  };

  LIB.sizeLabel = (index, link) => {
    const node = document.createElement("span");
    node.className = "media-size";
    node.setAttribute("aria-live","polite");
    let active = false;
    async function refresh() {
      const selected = link;
      const bytes = await bytesFor(selected[0],index);
      if (selected !== link) return;
      node.textContent = formatBytes(bytes);
      node.title = bytes ? LIB.fa(bytes) + " بایت" : "سرور حجم فایل را اعلام نکرد";
    }
    node.update = next => {
      link = next;
      node.textContent = "بررسی حجم…";
      node.title = "";
      if (active) refresh();
    };
    node.update(link);
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      active = true;
      refresh();
    });
    observer.observe(node);
    return node;
  };

  const teasers = globalThis.MYLIP_TEASERS;
  let hlsLibrary;
  function loadHls() {
    if (!hlsLibrary) hlsLibrary = new Promise((resolve,reject) => {
      const script = document.createElement("script");
      script.src = "hls-1.6.15.min.js";
      script.onload = () => resolve(window.Hls);
      script.onerror = () => { hlsLibrary = null; reject(Error("HLS unavailable")); };
      document.head.append(script);
    });
    return hlsLibrary;
  }
  // Native HLS on Safari, lazy hls.js on Chromium. Returning a cleanup
  // function also cancels a pending library load after the pointer leaves.
  LIB.attachPreview = (video, src, start, fail, muted = false) => {
    let hls, disposed = false;
    video.onerror = fail;
    const playlist = src.includes(".m3u8");
    const native = playlist && video.canPlayType("application/vnd.apple.mpegurl");
    let triedNative = false;
    function direct() {
      if (disposed) return;
      if (triedNative || (playlist && !native)) { fail(); return; }
      triedNative = true;
      hls?.destroy();
      hls = null;
      video.onerror = fail;
      video.src = src;
      start();
    }
    // Chromium reports "maybe" for HLS even when cross-origin segments
    // cannot be loaded by its native player. Prefer MSE in that case.
    if (playlist && native !== "probably" && window.MediaSource) {
      video.onerror = direct;
      loadHls().then(Hls => {
        if (disposed) return;
        if (!Hls.isSupported()) return direct();
        hls = new Hls({maxBufferLength:muted ? 5 : 20, capLevelToPlayerSize:true});
        hls.on(Hls.Events.ERROR, (_,error) => { if (error.fatal && hls) direct(); });
        hls.on(Hls.Events.MANIFEST_PARSED,start);
        hls.loadSource(src);
        hls.attachMedia(video);
      }).catch(direct);
    } else direct();
    return () => {
      disposed = true;
      video.onerror = null;
      hls?.destroy();
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  };

  LIB.playTrailer = function playTrailer(title, src) {
    let dispose;
    const box = document.createElement("dialog");
    box.className = "media-dialog";
    const close = document.createElement("button");
    close.className = "media-button";
    close.textContent = "بستن ×";
    close.onclick = () => box.close();
    const name = document.createElement("strong");
    name.textContent = title;
    const video = document.createElement("video");
    video.controls = video.playsInline = true;
    const message = document.createElement("p");
    message.textContent = "در حال بارگذاری تیزر…";
    video.onplaying = () => { message.textContent = ""; };
    const start = () => video.play().catch(error => {
      if (error.name === "NotAllowedError") message.textContent = "دکمهٔ پخش روی ویدیو را بزن.";
    });
    const original = src.startsWith("/api/teaser?") ? teasers[Number(src.split("=")[1])][2] : src;
    let triedDirect = src === original;
    const fail = () => {
      if (!triedDirect) {
        triedDirect = true;
        video.src = original.replace(/^http:/,"https:");
        start();
        return;
      }
      message.textContent = "سرور تیزر در دسترس نیست یا فایل پخش نمی‌شود.";
      if (window.Android?.playVideo) {
        const native = document.createElement("button");
        native.className = "media-button";
        native.textContent = "پخش با پلیر گوشی";
        native.onclick = () => { box.close(); window.Android.playVideo(original); };
        message.append(native);
      }
    };
    box.append(close,name,video,message);
    box.onclose = () => {
      dispose?.();
      box.remove();
    };
    document.body.append(box);
    box.showModal();
    dispose = LIB.attachPreview(video,src,start,fail);
  };

  const teaserPath = n => "/api/teaser?id=" + n;
  LIB.trailer = async (button,row,rec) => {
    if (!button) return;
    const n = teasers.findIndex(([title,id]) => id ? id === row[12] :
      row[2] === 0 && row[0].replace(/[آ-ی‌\s]+|\b(?:19|20)\d\d\b/g,"").toLowerCase() === title.replace(/ /g,"").toLowerCase());
    const src = n >= 0 ? teaserPath(n) :
      /^https:\/\/[^?#]+\.(mp4|webm|m4v)(?:[?#]|$)/i.test(rec.trailer) ? rec.trailer : "";
    const token = button._request = Symbol();
    button.hidden = false;
    button.classList.remove("unavailable");
    button.disabled = true;
    button.onclick = null;
    button.textContent = "بررسی تیزر…";
    button.setAttribute("aria-live","polite");
    let preview = rec.preview || src;
    if (!preview && row[12]) {
      try {
        const res = await fetch("/api/preview?id=" + encodeURIComponent(row[12]), {signal:AbortSignal.timeout(12000)});
        if (!res.ok) throw Error();
        const data = await res.json();
        if (data.src?.startsWith("https://play-edge.itunes.apple.com/")) preview = data.src;
      } catch {
        if (button._request !== token) return;
        button.disabled = false;
        button.textContent = "بررسی دوبارهٔ تیزر";
        button.onclick = () => LIB.trailer(button,row,rec);
        return;
      }
    }
    if (button._request !== token) return;
    if (!preview) {
      button.classList.add("unavailable");
      button.textContent = "تیزر موجود نیست";
      return;
    }
    button.disabled = false;
    button.textContent = "▶ پخش تیزر";
    button.onclick = () => LIB.playTrailer(row[0],preview);
  };
})();
