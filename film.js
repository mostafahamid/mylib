export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const searchParams = url.searchParams;

      const TMDB_API_KEY = (env && env.TMDB_API_KEY) ? env.TMDB_API_KEY : "f5155245b128a02e64d0f32eae522d75";
      const TMDB_BASE = "https://api.themoviedb.org/3";
      // سرویس scraping رایگان (Firecrawl) — bypass Cloudflare. کلید را در env.FIRECRAWL_API_KEY یا env.SCRAPE_API_KEY بگذارید.
      const SCRAPE_API_KEY = (env && env.FIRECRAWL_API_KEY) ? env.FIRECRAWL_API_KEY : ((env && env.SCRAPE_API_KEY) ? env.SCRAPE_API_KEY : null);
      const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

      // ==================== ایمن‌سازی XSS ====================
      function escapeHtml(s) {
        return String(s == null ? '' : s)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }
      function jsStr(s) {
        return JSON.stringify(String(s == null ? '' : s))
          .replace(/</g, '\\u003c')
          .replace(/>/g, '\\u003e')
          .replace(/&/g, '\\u0026');
      }
      // Single-quoted JS string safe for embedding inside a double-quoted HTML attribute
      function jsAttr(s) {
        return "'" + String(s == null ? '' : s)
          .replace(/\\/g, '\\\\')
          .replace(/'/g, "\\'")
          .replace(/\n/g, '\\n')
          .replace(/\r/g, '\\r') + "'";
      }

      // ==================== تابع جستجوی دانلود ====================
      function scorePost(url, title, year) {
        let slug = '';
        try { slug = decodeURIComponent(new URL(url).pathname).toLowerCase(); } catch (e) { slug = String(url).toLowerCase(); }
        const slugWords = slug.split(/[^a-z0-9\u0600-\u06FF]+/).filter(Boolean);
        const titleWords = String(title || '').toLowerCase().split(/[^a-z0-9\u0600-\u06FF]+/).filter(w => w.length > 2);
        let score = 0;
        for (const w of titleWords) {
          if (slugWords.includes(w)) score += 2;
          else if (slug.includes(w)) score += 1;
        }
        if (year && slug.includes(String(year))) score += 4;
        score -= Math.max(0, slugWords.length - titleWords.length) * 0.4;
        return score;
      }

      function extractPostLinks(html) {
        const re = /https?:\/\/[^"'\s<>]+/gi;
        const matches = html.match(re) || [];
        const seen = new Set();
        const posts = [];
        for (let m of matches) {
          m = m.replace(/[)"'.,;]+$/, '');
          if (seen.has(m)) continue;
          let pathname = '', host = '';
          try { const u = new URL(m); pathname = u.pathname; host = u.host; } catch (e) { continue; }
          if (pathname === '/' || pathname === '') continue;
          // only consider known download-site hosts
          if (!/(myf2ms|f2mland|film2movie|f2mc|f2m|digimovie|zardfilm)\./i.test(host)) continue;
          if (/\/(search|tag|category|author|page|feed|wp-|wp-admin|genre)/i.test(pathname)) continue;
          if (/\.(css|js|png|jpg|jpeg|gif|svg|ico|webp|woff|woff2|ttf)$/i.test(pathname)) continue;
          if (m.includes('?s=') || m.includes('?page=') || m.includes('?p=')) continue;
          seen.add(m);
          posts.push(m);
        }
        return posts;
      }

      function extractDirectLinks(html) {
        // هم لینک مستقیم فایل، هم لینک‌های دانلود دامنه‌های dl
        const re = /https?:\/\/[^"'\s<>]+?(?:\.(?:mkv|mp4|avi|m4v)|\/download\/[^"'\s<>]+)(?:\?[^"'\s<>]*)?/gi;
        const matches = html.match(re) || [];
        const seen = new Set();
        const out = [];
        for (let m of matches) {
          m = m.replace(/["')\]]+$/, '');
          // لینک‌های دانلود معمولاً روی ساب‌دامین dl هستند
          if (!/(dl\d*\.|download|\.mkv|\.mp4)/i.test(m)) continue;
          if (seen.has(m)) continue;
          seen.add(m); out.push(m);
        }
        return out;
      }

      const DL_CACHE = new Map();
      const DL_CACHE_TTL = 10 * 60 * 1000;
      function dlCacheKey(title, originalTitle, quality, year) {
        return `${String(title || '')}|${String(originalTitle || '')}|${String(quality || '')}|${String(year || '')}`;
      }

      // واکشی HTML با bypass Cloudflare (در صورت وجود کلید scraping) یا مستقیم
      async function fetchPageHtml(targetUrl) {
        if (SCRAPE_API_KEY) {
          try {
            const res = await withTimeout(fetch('https://api.firecrawl.dev/v1/scrape', {
              method: 'POST',
              headers: { 'Authorization': 'Bearer ' + SCRAPE_API_KEY, 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: targetUrl, formats: ['html'], onlyMainContent: false })
            }), 20000);
            if (res && res.ok) {
              const data = await res.json();
              const html = (data && data.data && (data.data.html || data.data.rawHtml)) || '';
              if (html && html.length > 200) return html;
            }
          } catch (e) { /* fall through to direct */ }
        }
        try {
          const origin = new URL(targetUrl).origin;
          const res = await withTimeout(fetch(targetUrl, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              'Accept-Language': 'fa-IR,fa;q=0.9,en;q=0.8',
              'Referer': origin + '/'
            }
          }), 8000);
          if (!res || !res.ok) return null;
          return await res.text();
        } catch (e) { return null; }
      }

      async function searchDownloadLink(title, originalTitle, quality = '', year = '') {
        const key = dlCacheKey(title, originalTitle, quality, year);
        const cached = DL_CACHE.get(key);
        if (cached && (Date.now() - cached.t) < DL_CACHE_TTL) {
          return cached.v;
        }
        const baseTitles = [originalTitle || title, title].filter(Boolean);
        const queries = [];
        for (const t of baseTitles) {
          queries.push(t);
          if (year) queries.push(`${t} ${year}`.trim());
          if (quality) queries.push(`${t} ${quality}`.trim());
        }
        // de-duplicate
        const uniqQueries = [...new Set(queries.map(q => q.trim()).filter(Boolean))];

        const sites = [
          { name: 'myf2ms.top', host: 'www.myf2ms.top', base: 'https://www.myf2ms.top' },
          { name: 'f2mland.top', host: 'www.f2mland.top', base: 'https://www.f2mland.top' },
          { name: 'film2movie.asia', host: 'www.film2movie.asia', base: 'https://www.film2movie.asia' },
        ];

              const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

        for (const q of uniqQueries) {
          for (const site of sites) {
            try {
              const searchUrl = `${site.base}/?s=${encodeURIComponent(q)}`;
              const html = await fetchPageHtml(searchUrl);
              if (!html) continue;
              // direct links on search page as fallback
              const directOnSearch = extractDirectLinks(html);
              if (directOnSearch.length > 0) {
                let links = directOnSearch;
                if (quality) {
                  const qLow = quality.toLowerCase();
                  const filtered = links.filter(l => l.toLowerCase().includes(qLow));
                  if (filtered.length) links = filtered;
                }
                const result = { link: links[0], source: site.name, links, postUrl: searchUrl };
                DL_CACHE.set(key, { v: result, t: Date.now() });
                if (DL_CACHE.size > 200) DL_CACHE.clear();
                return result;
              }
              const posts = extractPostLinks(html);
              if (posts.length === 0) continue;
              // sort by score, try top 3 posts
              const ranked = posts.map(p => ({ p, sc: scorePost(p, title, year) })).sort((a, b) => b.sc - a.sc).slice(0, 3);
              for (const { p: postUrl } of ranked) {
                try {
                  const postHtml = await fetchPageHtml(postUrl);
                  if (!postHtml) continue;
                  let links = extractDirectLinks(postHtml);
                  if (quality) {
                    const qLow = quality.toLowerCase();
                    const filtered = links.filter(l => l.toLowerCase().includes(qLow));
                    if (filtered.length) links = filtered;
                  }
                  if (links.length > 0) {
                    const result = { link: links[0], source: site.name, links, postUrl };
                    DL_CACHE.set(key, { v: result, t: Date.now() });
                    if (DL_CACHE.size > 200) DL_CACHE.clear();
                    return result;
                  }
                } catch (e) { continue; }
              }
            } catch (e) { continue; }
          }
        }
        // Do not cache failures so retries can succeed
        return null;
      }

      // ==================== رندر هدر ====================
      function renderHeader(activeTab, searchQuery) {
        return `
          <div class="header">
            <div class="header-content">
              <div class="logo">
                <span class="logo-icon">🎬</span>
                <span class="logo-text">آدام فیلم</span>
              </div>
              <form action="/search" method="GET" class="search-form">
                <input type="text" name="q" placeholder="جستجوی فیلم و سریال..." value="${escapeHtml(searchQuery || '')}">
                <button type="submit">جستجو</button>
              </form>
            </div>
            <div class="nav">
              <a href="/" class="${activeTab === 'movies' ? 'active' : ''}">فیلم‌ها</a>
              <a href="/tv" class="${activeTab === 'tv' ? 'active' : ''}">سریال‌ها</a>
              <a href="/turkish-series">سریال ترکی</a>
              <a href="/korean-series">سریال کره‌ای</a>
              <a href="/asian-series">سریال آسیایی</a>
              <a href="/top250-movies">250 فیلم برتر</a>
              <a href="/top250-tv">250 سریال برتر</a>
            </div>
          </div>`;
      }

      function generateHTML(content, activeTab = 'movies', searchQuery = '') {
        return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>آدام فیلم | دانلود فیلم و سریال</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;700&display=swap');
    
    * { margin:0; padding:0; box-sizing:border-box; }
    body {
      font-family: 'Vazirmatn', Tahoma, sans-serif;
      background: #0f0f1a;
      color: #fff;
      direction: rtl;
      line-height: 1.6;
    }
    
    .header {
      background: #1a1a2e;
      border-bottom: 2px solid #e50914;
      position: sticky;
      top: 0;
      z-index: 100;
    }
    .header-content {
      max-width: 1400px;
      margin: 0 auto;
      padding: 18px 30px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
    }
    .logo {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .logo-icon { font-size: 30px; }
    .logo-text {
      font-size: 26px;
      font-weight: 700;
      color: #e50914;
    }
    
    .search-form {
      display: flex;
      background: #161623;
      border-radius: 8px;
      border: 1px solid #2a2a3e;
      overflow: hidden;
      width: 100%;
      max-width: 400px;
    }
    .search-form input {
      flex: 1;
      padding: 12px 18px;
      background: transparent;
      border: none;
      color: white;
      font-size: 15px;
    }
    .search-form button {
      padding: 12px 22px;
      background: #e50914;
      border: none;
      color: white;
      font-weight: 600;
      cursor: pointer;
    }
    
    .nav {
      background: #161623;
      padding: 0 30px;
    }
    .nav a {
      display: inline-block;
      padding: 14px 18px;
      color: #aaa;
      text-decoration: none;
      font-weight: 500;
      transition: 0.3s;
      white-space: nowrap;
    }
    .nav a:hover, .nav a.active {
      color: white;
      background: #e50914;
      border-radius: 6px;
    }
    
    .container {
      max-width: 1400px;
      margin: 40px auto;
      padding: 0 30px;
    }
    
    .page-title {
      font-size: 26px;
      margin-bottom: 30px;
      padding-right: 18px;
      border-right: 5px solid #e50914;
    }
    
    .movies-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(185px, 1fr));
      gap: 22px;
    }
    
    .movie-card {
      background: #1a1a2e;
      border-radius: 12px;
      overflow: hidden;
      transition: all 0.3s;
      border: 1px solid #2a2a3e;
      cursor: pointer;
    }
    .movie-card:hover {
      transform: translateY(-8px);
      box-shadow: 0 20px 40px rgba(229,9,20,0.2);
      border-color: #e50914;
    }
    .movie-card img {
      width: 100%;
      height: 270px;
      object-fit: cover;
    }
    .movie-info {
      padding: 14px;
    }
    .movie-info h3 {
      font-size: 15px;
      font-weight: 600;
      margin-bottom: 6px;
      line-height: 1.3;
    }
    .movie-meta {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 12px;
      color: #888;
    }
    
    .section {
      margin-top: 50px;
      padding: 28px;
      background: #161623;
      border-radius: 16px;
    }
    .section h3 {
      color: #e50914;
      margin-bottom: 18px;
      font-size: 20px;
    }
    
    .quality-btn {
      background: #2a2a3e;
      color: white;
      border: 2px solid #e50914;
      padding: 12px 28px;
      border-radius: 50px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.3s;
      margin: 5px;
    }
    .quality-btn:hover {
      background: #e50914;
      transform: translateY(-2px);
    }
    
    .player-tabs {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
      margin-bottom: 15px;
    }
    .player-tab {
      background: #2a2a3e;
      color: white;
      border: none;
      padding: 10px 22px;
      border-radius: 50px;
      font-weight: 600;
      cursor: pointer;
    }
    .player-tab.active {
      background: #e50914;
    }
    
    .video-container {
      position: relative;
      padding-bottom: 56.25%;
      height: 0;
      overflow: hidden;
      border-radius: 14px;
      background: #000;
    }
    .video-container iframe {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
    }
    
    .download-result {
      margin-top: 18px;
      padding: 16px;
      background: #111;
      border-radius: 12px;
      border: 1px solid #2a2a3e;
    }
    
    .info-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 16px;
      margin-top: 20px;
    }
    .info-item {
      background: #1f1f2e;
      padding: 13px 16px;
      border-radius: 10px;
    }
    .info-label {
      color: #888;
      font-size: 12px;
      margin-bottom: 4px;
    }
    .info-value {
      font-weight: 600;
      font-size: 15px;
    }
    
    .more-info-btn {
      background: #2a2a3e;
      color: white;
      border: 2px solid #666;
      padding: 10px 24px;
      border-radius: 50px;
      font-size: 14px;
      cursor: pointer;
      margin-top: 18px;
    }
    .more-info-btn:hover {
      border-color: #e50914;
    }
    
    .extra-info {
      display: none;
      margin-top: 20px;
      padding-top: 20px;
      border-top: 1px solid #2a2a3e;
    }
    .extra-info.show {
      display: block;
    }
    
    .episode-container {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 5px 0;
      flex-wrap: wrap;
    }
    .episode-btn {
      background: #2a2a3e;
      color: white;
      border: 1px solid #e50914;
      padding: 7px 14px;
      border-radius: 8px;
      cursor: pointer;
      font-size: 13px;
    }
    .episode-btn:hover {
      background: #e50914;
    }
    
    .pagination {
      display: flex;
      justify-content: center;
      gap: 12px;
      margin-top: 40px;
    }
    .pagination a, .pagination span {
      padding: 10px 18px;
      background: #1a1a2e;
      border: 1px solid #2a2a3e;
      border-radius: 8px;
      color: white;
      text-decoration: none;
    }
    .pagination .active {
      background: #e50914;
      border-color: #e50914;
    }
    
    .download-sources {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 15px;
    }
    .source-btn {
      background: #2a2a3e;
      color: white;
      border: 2px solid #666;
      padding: 10px 20px;
      border-radius: 50px;
      font-size: 14px;
      cursor: pointer;
      text-decoration: none;
      display: inline-block;
    }
    .source-btn:hover {
      border-color: #e50914;
      background: #3a3a4e;
    }
  </style>
</head>
<body>
  ${renderHeader(activeTab, searchQuery)}
  <div class="container">
    ${content}
  </div>
</body>
</html>`;
      }

      // ==================== تابع صفحه‌بندی ====================
      function getPagination(currentPage, totalPages, baseUrl) {
        let html = `<div class="pagination">`;
        if (currentPage > 1) html += `<a href="${baseUrl}?page=${currentPage - 1}">◀ صفحه قبل</a>`;
        html += `<span class="active">صفحه ${currentPage} از ${totalPages}</span>`;
        if (currentPage < totalPages) html += `<a href="${baseUrl}?page=${currentPage + 1}">صفحه بعد ▶</a>`;
        html += `</div>`;
        return html;
      }

      // ==================== صفحه جستجو ====================
      if (path === "/search") {
        const query = searchParams.get("q") || "";
        const page = parseInt(searchParams.get("page")) || 1;

        if (!query) {
          return new Response(generateHTML(`<h2 class="page-title">لطفاً عبارت جستجو را وارد کنید</h2>`), { 
            headers: { "Content-Type": "text/html;charset=UTF-8" } 
          });
        }

        const res = await fetch(`${TMDB_BASE}/search/multi?api_key=${TMDB_API_KEY}&language=fa-IR&query=${encodeURIComponent(query)}&page=${page}`);
        const data = await res.json();
        const totalPages = Math.min(data.total_pages || 1, 500);

        let html = `<h2 class="page-title">نتایج جستجو برای: "${escapeHtml(query)}"</h2><div class="movies-grid">`;

        for (const item of data.results || []) {
          if (item.media_type === "movie") {
            html += `<div class="movie-card" onclick="location.href='/movie/${item.id}'"><img src="https://image.tmdb.org/t/p/w500${item.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(item.title)}"><div class="movie-info"><h3>${escapeHtml(item.title)}</h3><div class="movie-meta"><span>⭐ ${item.vote_average?.toFixed(1) || '?'}</span><span>${item.release_date ? item.release_date.split('-')[0] : ''}</span></div></div></div>`;
          } else if (item.media_type === "tv") {
            html += `<div class="movie-card" onclick="location.href='/tv/${item.id}'"><img src="https://image.tmdb.org/t/p/w500${item.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(item.name)}"><div class="movie-info"><h3>${escapeHtml(item.name)}</h3><div class="movie-meta"><span>⭐ ${item.vote_average?.toFixed(1) || '?'}</span><span>${item.first_air_date ? item.first_air_date.split('-')[0] : ''}</span></div></div></div>`;
          }
        }
        html += `</div>`;
        html += getPagination(page, totalPages, `/search?q=${encodeURIComponent(query)}`);

        return new Response(generateHTML(html, 'movies', query), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== صفحه اصلی فیلم‌ها ====================
      if (path === "/" || path === "") {
        const page = parseInt(searchParams.get("page")) || 1;
        const res = await fetch(`${TMDB_BASE}/movie/now_playing?api_key=${TMDB_API_KEY}&language=fa-IR&page=${page}`);
        const data = await res.json();
        const totalPages = Math.min(data.total_pages || 10, 500);

        let html = `<h2 class="page-title">🎬 فیلم‌های در حال پخش</h2><div class="movies-grid">`;
        for (const m of data.results || []) {
          html += `<div class="movie-card" onclick="location.href='/movie/${m.id}'"><img src="https://image.tmdb.org/t/p/w500${m.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(m.title)}"><div class="movie-info"><h3>${escapeHtml(m.title)}</h3><div class="movie-meta"><span>⭐ ${m.vote_average?.toFixed(1) || '?'}</span><span>${m.release_date ? m.release_date.split('-')[0] : ''}</span></div></div></div>`;
        }
        html += `</div>`;
        html += getPagination(page, totalPages, "/");
        return new Response(generateHTML(html, 'movies'), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== صفحه سریال‌ها ====================
      if (path === "/tv") {
        const page = parseInt(searchParams.get("page")) || 1;
        const res = await fetch(`${TMDB_BASE}/tv/on_the_air?api_key=${TMDB_API_KEY}&language=fa-IR&page=${page}`);
        const data = await res.json();
        const totalPages = Math.min(data.total_pages || 10, 500);

        let html = `<h2 class="page-title">📺 سریال‌های در حال پخش</h2><div class="movies-grid">`;
        for (const m of data.results || []) {
          html += `<div class="movie-card" onclick="location.href='/tv/${m.id}'"><img src="https://image.tmdb.org/t/p/w500${m.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(m.name)}"><div class="movie-info"><h3>${escapeHtml(m.name)}</h3><div class="movie-meta"><span>⭐ ${m.vote_average?.toFixed(1) || '?'}</span><span>${m.first_air_date ? m.first_air_date.split('-')[0] : ''}</span></div></div></div>`;
        }
        html += `</div>`;
        html += getPagination(page, totalPages, "/tv");
        return new Response(generateHTML(html, 'tv'), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== سریال ترکی ====================
      if (path === "/turkish-series") {
        const page = parseInt(searchParams.get("page")) || 1;
        const res = await fetch(`${TMDB_BASE}/discover/tv?api_key=${TMDB_API_KEY}&language=fa-IR&with_origin_country=TR&page=${page}&sort_by=popularity.desc`);
        const data = await res.json();
        const totalPages = Math.min(data.total_pages || 10, 500);

        let html = `<h2 class="page-title">🇹🇷 سریال‌های ترکی</h2><div class="movies-grid">`;
        for (const m of data.results || []) {
          html += `<div class="movie-card" onclick="location.href='/tv/${m.id}'"><img src="https://image.tmdb.org/t/p/w500${m.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(m.name)}"><div class="movie-info"><h3>${escapeHtml(m.name)}</h3><div class="movie-meta"><span>⭐ ${m.vote_average?.toFixed(1) || '?'}</span><span>${m.first_air_date ? m.first_air_date.split('-')[0] : ''}</span></div></div></div>`;
        }
        html += `</div>`;
        html += getPagination(page, totalPages, "/turkish-series");
        return new Response(generateHTML(html, 'turkish-series'), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== سریال کره‌ای ====================
      if (path === "/korean-series") {
        const page = parseInt(searchParams.get("page")) || 1;
        const res = await fetch(`${TMDB_BASE}/discover/tv?api_key=${TMDB_API_KEY}&language=fa-IR&with_origin_country=KR&page=${page}&sort_by=popularity.desc`);
        const data = await res.json();
        const totalPages = Math.min(data.total_pages || 10, 500);

        let html = `<h2 class="page-title">🇰🇷 سریال‌های کره‌ای</h2><div class="movies-grid">`;
        for (const m of data.results || []) {
          html += `<div class="movie-card" onclick="location.href='/tv/${m.id}'"><img src="https://image.tmdb.org/t/p/w500${m.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(m.name)}"><div class="movie-info"><h3>${escapeHtml(m.name)}</h3><div class="movie-meta"><span>⭐ ${m.vote_average?.toFixed(1) || '?'}</span><span>${m.first_air_date ? m.first_air_date.split('-')[0] : ''}</span></div></div></div>`;
        }
        html += `</div>`;
        html += getPagination(page, totalPages, "/korean-series");
        return new Response(generateHTML(html, 'korean-series'), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== سریال آسیایی ====================
      if (path === "/asian-series") {
        const page = parseInt(searchParams.get("page")) || 1;
        const res = await fetch(`${TMDB_BASE}/discover/tv?api_key=${TMDB_API_KEY}&language=fa-IR&with_origin_country=JP|CN|TH|ID&page=${page}&sort_by=popularity.desc`);
        const data = await res.json();
        const totalPages = Math.min(data.total_pages || 10, 500);

        let html = `<h2 class="page-title">🌏 سریال‌های آسیایی</h2><div class="movies-grid">`;
        for (const m of data.results || []) {
          html += `<div class="movie-card" onclick="location.href='/tv/${m.id}'"><img src="https://image.tmdb.org/t/p/w500${m.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(m.name)}"><div class="movie-info"><h3>${escapeHtml(m.name)}</h3><div class="movie-meta"><span>⭐ ${m.vote_average?.toFixed(1) || '?'}</span><span>${m.first_air_date ? m.first_air_date.split('-')[0] : ''}</span></div></div></div>`;
        }
        html += `</div>`;
        html += getPagination(page, totalPages, "/asian-series");
        return new Response(generateHTML(html, 'asian-series'), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== 250 فیلم برتر ====================
      if (path === "/top250-movies") {
        const page = parseInt(searchParams.get("page")) || 1;
        const res = await fetch(`${TMDB_BASE}/movie/top_rated?api_key=${TMDB_API_KEY}&language=fa-IR&page=${page}`);
        const data = await res.json();
        const totalPages = Math.min(data.total_pages || 10, 500);

        let html = `<h2 class="page-title">⭐ ۲۵۰ فیلم برتر IMDb</h2><div class="movies-grid">`;
        for (const m of data.results || []) {
          html += `<div class="movie-card" onclick="location.href='/movie/${m.id}'"><img src="https://image.tmdb.org/t/p/w500${m.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(m.title)}"><div class="movie-info"><h3>${escapeHtml(m.title)}</h3><div class="movie-meta"><span>⭐ ${m.vote_average?.toFixed(1) || '?'}</span><span>${m.release_date ? m.release_date.split('-')[0] : ''}</span></div></div></div>`;
        }
        html += `</div>`;
        html += getPagination(page, totalPages, "/top250-movies");
        return new Response(generateHTML(html, 'top250-movies'), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== 250 سریال برتر ====================
      if (path === "/top250-tv") {
        const page = parseInt(searchParams.get("page")) || 1;
        const res = await fetch(`${TMDB_BASE}/tv/top_rated?api_key=${TMDB_API_KEY}&language=fa-IR&page=${page}`);
        const data = await res.json();
        const totalPages = Math.min(data.total_pages || 10, 500);

        let html = `<h2 class="page-title">🏆 ۲۵۰ سریال برتر IMDb</h2><div class="movies-grid">`;
        for (const m of data.results || []) {
          html += `<div class="movie-card" onclick="location.href='/tv/${m.id}'"><img src="https://image.tmdb.org/t/p/w500${m.poster_path}" onerror="this.src='https://placehold.co/185x270?text=No+Image'" alt="${escapeHtml(m.name)}"><div class="movie-info"><h3>${escapeHtml(m.name)}</h3><div class="movie-meta"><span>⭐ ${m.vote_average?.toFixed(1) || '?'}</span><span>${m.first_air_date ? m.first_air_date.split('-')[0] : ''}</span></div></div></div>`;
        }
        html += `</div>`;
        html += getPagination(page, totalPages, "/top250-tv");
        return new Response(generateHTML(html, 'top250-tv'), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== صفحه فیلم ====================
      if (path.startsWith("/movie/")) {
        const movieId = path.split("/")[2];
        const tmdbRes = await fetch(`${TMDB_BASE}/movie/${movieId}?api_key=${TMDB_API_KEY}&language=fa-IR&append_to_response=credits`);
        const movie = await tmdbRes.json();
        const imdbId = movie.imdb_id || movieId;

        const genres = movie.genres ? movie.genres.map(g => g.name).join(' • ') : 'نامشخص';
        const runtime = movie.runtime ? `${movie.runtime} دقیقه` : 'نامشخص';
        const cast = movie.credits?.cast?.slice(0, 8).map(c => c.name).join(' • ') || 'نامشخص';
        const director = movie.credits?.crew?.find(c => c.job === 'Director')?.name || 'نامشخص';

        const cleanTitle = movie.original_title || movie.title;
        const movieYear = movie.release_date ? movie.release_date.split('-')[0] : '';

        const content = `
          <div class="section">
            <h1 style="font-size:34px;margin-bottom:8px">${escapeHtml(movie.title)}</h1>
            <p style="color:#aaa;margin-bottom:20px;font-size:17px">${escapeHtml(movie.original_title)} (${movie.release_date ? movie.release_date.split('-')[0] : ''})</p>

            <div class="info-grid">
              <div class="info-item"><div class="info-label">⭐ امتیاز</div><div class="info-value">${movie.vote_average?.toFixed(1) || '?'} / 10</div></div>
              <div class="info-item"><div class="info-label">📅 تاریخ انتشار</div><div class="info-value">${movie.release_date || 'نامشخص'}</div></div>
              <div class="info-item"><div class="info-label">🎭 ژانر</div><div class="info-value">${escapeHtml(genres)}</div></div>
              <div class="info-item"><div class="info-label">⏱ مدت زمان</div><div class="info-value">${escapeHtml(runtime)}</div></div>
            </div>

            <div style="margin-top:28px"><h3>📝 خلاصه داستان</h3><p style="margin-top:10px;line-height:1.8;color:#ddd">${escapeHtml(movie.overview || 'خلاصه‌ای ثبت نشده است.')}</p></div>

            <div style="margin-top:28px"><h3>🎭 عوامل فیلم</h3><div class="info-grid" style="margin-top:12px"><div class="info-item"><div class="info-label">🎬 کارگردان</div><div class="info-value">${escapeHtml(director)}</div></div><div class="info-item"><div class="info-label">👥 بازیگران اصلی</div><div class="info-value">${escapeHtml(cast)}</div></div></div></div>

            <button class="more-info-btn" onclick="toggleExtraInfo()">📖 اطلاعات بیشتر</button>
            <div id="extra-info" class="extra-info">
              <div class="info-grid">
                <div class="info-item"><div class="info-label">🌐 وبسایت رسمی</div><div class="info-value">${movie.homepage || 'ندارد'}</div></div>
                <div class="info-item"><div class="info-label">🔢 وضعیت</div><div class="info-value">${movie.status || 'نامشخص'}</div></div>
              </div>
            </div>

            <h3 style="margin-top:45px">🎬 پخش آنلاین فیلم</h3>
            <div class="player-tabs">
              <button class="player-tab active" onclick="switchPlayer(${jsAttr('https://vidsrc.xyz/embed/movie/' + encodeURIComponent(imdbId))}, this)">Vidsrc</button>
              <button class="player-tab" onclick="switchPlayer(${jsAttr('https://www.2embed.cc/embed/' + encodeURIComponent(imdbId))}, this)">2Embed</button>
              <button class="player-tab" onclick="switchPlayer(${jsAttr('https://vidsrc.to/embed/movie/' + encodeURIComponent(imdbId))}, this)">Vidsrc.to</button>
              <button class="player-tab" onclick="switchPlayer(${jsAttr('https://embed.su/embed/movie/' + encodeURIComponent(imdbId))}, this)">Embed.su</button>
            </div>
            <div class="video-container" id="player-container"><iframe src="https://vidsrc.xyz/embed/movie/${encodeURIComponent(imdbId)}" frameborder="0" allowfullscreen></iframe></div>
            <p style="font-size:12px;color:#888;margin-top:10px">💡 بعضی پخش‌کننده‌ها زیرنویس فارسی دارند.</p>

            <h3 style="margin-top:45px">🎬 پخش آنلاین (MP4)</h3>
            <div style="background:#1f1f2e;padding:18px;border-radius:14px">
              <video id="online-player" controls playsinline style="width:100%;max-height:480px;border-radius:10px;background:#000"></video>
              <p style="font-size:11px;color:#666;margin-top:8px">فقط لینک‌های MP4 در مرورگر پخش می‌شوند؛ زیرنویس‌های soft در فایل MKV توسط مرورگر نمایش داده نمی‌شوند. برای زیرنویس خارجی (.vtt) آدرس را وارد کنید:</p>
              <div style="display:flex;gap:8px;margin-top:6px">
                <input id="subtitle-url" type="text" placeholder="آدرس فایل زیرنویس (.vtt)" style="flex:1;padding:8px;background:#111;border:1px solid #333;color:#fff;border-radius:6px">
                <button class="quality-btn" style="padding:8px 16px;font-size:13px" onclick="addSubtitleTrack()">➕ زیرنویس</button>
                <button class="quality-btn" style="padding:8px 16px;font-size:13px" onclick="loadOnlinePlayer()">▶ بارگذاری</button>
              </div>
            </div>
            <script>
              async function loadOnlinePlayer() {
                try {
                  const res = await fetch('/api/get-download?title=' + encodeURIComponent(${jsStr(cleanTitle)}) + '&original=' + encodeURIComponent(${jsStr(movie.title)}) + '&quality=&year=' + encodeURIComponent(${jsStr(movieYear)}));
                  const data = await res.json();
                  if (data.success && data.links && data.links.length) {
                    const mp4 = data.links.find(l => /\.mp4(\?|$)/i.test(l));
                    if (!mp4) { alert('لینک MP4 یافت نشد.'); return; }
                    const v = document.getElementById('online-player');
                    v.src = mp4;
                    v.load();
                  } else {
                    alert('لینک ویدیو یافت نشد.');
                  }
                } catch (e) { alert('خطا در بارگذاری ویدیو.'); }
              }
              function addSubtitleTrack() {
                const url = document.getElementById('subtitle-url').value.trim();
                if (!url) return;
                const v = document.getElementById('online-player');
                const track = document.createElement('track');
                track.kind = 'subtitles';
                track.label = 'فارسی';
                track.srclang = 'fa';
                track.src = url;
                track.default = true;
                v.appendChild(track);
              }
            </script>

            <h3 style="margin-top:45px">📥 منابع دانلود (چند سایت)</h3>
            <p style="font-size:12px;color:#888;margin-bottom:10px">اگر کلید Firecrawl (رایگان) در Worker تنظیم شده باشد، لینک مستقیم به‌صورت خودکار استخراج می‌شود؛ در غیر این صورت روی منابع زیر کلیک کنید — در مرورگر شما باز می‌شوند.</p>
            <div class="download-sources">
              <a href="https://www.myf2ms.top/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">myf2ms.top</a>
              <a href="https://zardfilm.in/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">zardfilm.in</a>
              <a href="https://www.f2mland.top/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">f2mland.top</a>
              <a href="https://www.film2movie.asia/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">Film2Movie</a>
              <a href="https://www.f2mc.top/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">f2mc.top</a>
              <a href="https://digimovie.vip/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">Digimovie</a>
              <a href="https://www.f2m.top/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">f2m.top</a>
            </div>
          </div>

          <script>
            function switchPlayer(src, btn) {
              document.querySelectorAll('.player-tab').forEach(b => b.classList.remove('active'));
              btn.classList.add('active');
              document.getElementById('player-container').innerHTML = '<iframe src="' + src + '" frameborder="0" allowfullscreen></iframe>';
            }
            function toggleExtraInfo() {
              document.getElementById('extra-info').classList.toggle('show');
            }
          </script>
        `;
        return new Response(generateHTML(content), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== صفحه سریال ====================
      if (path.startsWith("/tv/")) {
        const tvId = path.split("/")[2];
        const tmdbRes = await fetch(`${TMDB_BASE}/tv/${tvId}?api_key=${TMDB_API_KEY}&language=fa-IR&append_to_response=credits,external_ids`);
        const tv = await tmdbRes.json();
        const imdbId = tv.external_ids?.imdb_id || tv.imdb_id || tvId;

        let seasonsHtml = '';
        if (tv.seasons && tv.seasons.length > 0) {
          for (const season of tv.seasons) {
            if (season.season_number === 0) continue;
            const seasonRes = await fetch(`${TMDB_BASE}/tv/${tvId}/season/${season.season_number}?api_key=${TMDB_API_KEY}&language=fa-IR`);
            const seasonData = await seasonRes.json();

            seasonsHtml += `<div style="margin-bottom:30px"><h4 style="color:#e50914;margin-bottom:14px">فصل ${season.season_number}</h4>`;
            for (const ep of seasonData.episodes || []) {
              const embedUrl = `https://vidsrc.xyz/embed/tv/${encodeURIComponent(imdbId)}/${season.season_number}/${ep.episode_number}`;
              const episodeTitle = `${tv.name} S${season.season_number}E${ep.episode_number}`;
              seasonsHtml += `
                <div class="episode-container">
                  <button class="episode-btn" onclick="playEpisode(${jsAttr(embedUrl)}, this)">▶ پخش قسمت ${ep.episode_number}</button>
                  <button class="episode-btn" style="background:#1f1f2e;border-color:#666" onclick="downloadEpisode(${jsAttr(episodeTitle)}, ${jsAttr(tv.original_name)}, this)">📥 دانلود</button>
                </div>`;
            }
            seasonsHtml += `</div>`;
          }
        }

        const genres = tv.genres ? tv.genres.map(g => g.name).join(' • ') : 'نامشخص';
        const cast = tv.credits?.cast?.slice(0, 8).map(c => c.name).join(' • ') || 'نامشخص';
        const creator = tv.created_by?.map(c => c.name).join(' • ') || 'نامشخص';
        const cleanTitle = tv.original_name || tv.name;
        const tvYear = tv.first_air_date ? tv.first_air_date.split('-')[0] : '';

        const content = `
          <div class="section">
            <h1 style="font-size:34px;margin-bottom:8px">${escapeHtml(tv.name)}</h1>
            <p style="color:#aaa;margin-bottom:20px;font-size:17px">${escapeHtml(tv.original_name)} (${tv.first_air_date ? tv.first_air_date.split('-')[0] : ''})</p>

            <div class="info-grid">
              <div class="info-item"><div class="info-label">⭐ امتیاز</div><div class="info-value">${tv.vote_average?.toFixed(1) || '?'} / 10</div></div>
              <div class="info-item"><div class="info-label">📅 اولین پخش</div><div class="info-value">${tv.first_air_date || 'نامشخص'}</div></div>
              <div class="info-item"><div class="info-label">🎭 ژانر</div><div class="info-value">${escapeHtml(genres)}</div></div>
              <div class="info-item"><div class="info-label">📺 تعداد فصل</div><div class="info-value">${tv.number_of_seasons || 0} فصل</div></div>
            </div>

            <div style="margin-top:28px"><h3>📝 خلاصه داستان</h3><p style="margin-top:10px;line-height:1.8;color:#ddd">${escapeHtml(tv.overview || 'خلاصه‌ای ثبت نشده است.')}</p></div>

            <div style="margin-top:28px"><h3>🎭 عوامل سریال</h3><div class="info-grid" style="margin-top:12px"><div class="info-item"><div class="info-label">✍️ سازنده</div><div class="info-value">${escapeHtml(creator)}</div></div><div class="info-item"><div class="info-label">👥 بازیگران اصلی</div><div class="info-value">${escapeHtml(cast)}</div></div></div></div>

            <h3 style="margin-top:45px">🎬 پخش آنلاین و دانلود (قسمت به قسمت)</h3>
            <div style="background:#1f1f2e;padding:22px;border-radius:14px">${seasonsHtml || '<p>اطلاعات قسمت‌ها در دسترس نیست.</p>'}</div>

            <div class="video-container" id="player-container" style="margin-top:18px;display:none"><iframe id="episode-player" frameborder="0" allowfullscreen></iframe></div>

            <h3 style="margin-top:45px">📥 منابع دانلود (چند سایت)</h3>
            <p style="font-size:12px;color:#888;margin-bottom:10px">اگر کلید Firecrawl (رایگان) در Worker تنظیم شده باشد، لینک مستقیم به‌صورت خودکار استخراج می‌شود؛ در غیر این صورت روی منابع زیر کلیک کنید — در مرورگر شما باز می‌شوند.</p>
            <div class="download-sources">
              <a href="https://www.myf2ms.top/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">myf2ms.top</a>
              <a href="https://zardfilm.in/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">zardfilm.in</a>
              <a href="https://www.f2mland.top/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">f2mland.top</a>
              <a href="https://www.film2movie.asia/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">Film2Movie</a>
              <a href="https://www.f2mc.top/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">f2mc.top</a>
              <a href="https://digimovie.vip/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">Digimovie</a>
              <a href="https://www.f2m.top/?s=${encodeURIComponent(cleanTitle)}" target="_blank" class="source-btn">f2m.top</a>
            </div>
          </div>

          <script>
            function playEpisode(embedUrl, btn) {
              document.querySelectorAll('.episode-btn').forEach(b => b.style.background = '#2a2a3e');
              btn.style.background = '#e50914';
              const container = document.getElementById('player-container');
              const iframe = document.getElementById('episode-player');
              iframe.src = embedUrl;
              container.style.display = 'block';
              container.scrollIntoView({ behavior: 'smooth' });
            }
            async function downloadEpisode(episodeTitle, originalName, btn) {
              const originalText = btn.innerHTML;
              btn.innerHTML = '⏳ در حال جستجو...';
              btn.disabled = true;
              try {
                const res = await fetch('/api/get-download?title=' + encodeURIComponent(episodeTitle) + '&original=' + encodeURIComponent(originalName || '') + '&quality=&year=${tvYear}');
                const data = await res.json();
                if (data.success && data.link) window.open(data.link, '_blank');
                else window.open('https://www.myf2ms.top/?s=' + encodeURIComponent(episodeTitle), '_blank');
              } catch(e) {
                window.open('https://www.myf2ms.top/?s=' + encodeURIComponent(episodeTitle), '_blank');
              }
              btn.innerHTML = originalText;
              btn.disabled = false;
            }
          </script>
        `;
        return new Response(generateHTML(content), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
      }

      // ==================== API دانلود ====================
      if (path.startsWith("/api/get-download")) {
        const title = searchParams.get("title");
        const original = searchParams.get("original") || "";
        const quality = searchParams.get("quality") || "";
        const year = searchParams.get("year") || "";

        if (!title) return new Response(JSON.stringify({ success: false }), { headers: { "Content-Type": "application/json" } });

        // Persistent cache across isolates (Cloudflare Cache API)
        const cacheKey = new Request(`https://film-cache.local/api/get-download?title=${encodeURIComponent(title)}&original=${encodeURIComponent(original)}&quality=${encodeURIComponent(quality)}&year=${encodeURIComponent(year)}`);
        let cache = null;
        try { cache = (typeof caches !== 'undefined') ? caches.default : null; } catch (e) { cache = null; }
        if (cache) {
          try {
            const hit = await cache.match(cacheKey);
            if (hit) return hit;
          } catch (e) { /* ignore */ }
        }

        const result = await searchDownloadLink(title, original, quality, year);

        let resp;
        if (result && result.link) {
          resp = new Response(JSON.stringify({ success: true, link: result.link, source: result.source, links: result.links || [result.link], postUrl: result.postUrl }), {
            headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" }
          });
        } else {
          resp = new Response(JSON.stringify({ success: false }), {
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
          });
        }
        // Cache only successful results; never cache failures
        if (cache && result && result.link) {
          try { await cache.put(cacheKey, resp.clone()); } catch (e) { /* ignore */ }
        }
        return resp;
      }

      if (path === "/api/debug") {
        const q = searchParams.get("q") || "Inception";
        const out = [];
        const sites = ["https://www.myf2ms.top", "https://www.f2mland.top", "https://www.film2movie.asia"];
        out.push({ scrapeKeyPresent: !!SCRAPE_API_KEY, note: SCRAPE_API_KEY ? 'Firecrawl key found' : 'No scrape key; using direct fetch (likely blocked)' });
        for (const base of sites) {
          const u = `${base}/?s=${encodeURIComponent(q)}`;
          try {
            const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'fa-IR,fa;q=0.9,en;q=0.8', 'Referer': base + '/' } });
            const html = await r.text();
            out.push({ site: base, status: r.status, ok: r.ok, len: html.length,
              directLinks: (html.match(/https?:\/\/[^"'\s<>]+\.(?:mkv|mp4)(?:\?[^"'\s<>]*)?/gi) || []).slice(0, 5),
              sample: html.slice(0, 300) });
          } catch (e) { out.push({ site: base, error: String(e) }); }
        }
        if (SCRAPE_API_KEY) {
          try {
            const testUrl = 'https://www.myf2ms.top/?s=Inception';
            const html = await fetchPageHtml(testUrl);
            out.push({ via: 'firecrawl', site: 'https://www.myf2ms.top', ok: !!html, len: html ? html.length : 0, directLinks: html ? (html.match(/https?:\/\/[^"'\s<>]+\.(?:mkv|mp4)(?:\?[^"'\s<>]*)?/gi) || []).slice(0, 5) : [] });
          } catch (e) { out.push({ via: 'firecrawl', error: String(e) }); }
        }
        return new Response(JSON.stringify(out, null, 2), { headers: { "Content-Type": "application/json;charset=UTF-8" } });
      }

      return new Response("صفحه یافت نشد", { status: 404 });

    } catch (error) {
      return new Response(`<html><body style="background:#0f0f1a;color:white;text-align:center;padding:50px"><h1>خطا</h1><p>${error.message}</p></body></html>`, { status: 500 });
    }
  }
};