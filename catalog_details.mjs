import fs from "node:fs";

const states = {
  "Returning Series": "در حال پخش", Ended: "پایان‌یافته", Canceled: "لغوشده",
  "In Production": "در دست تولید", Planned: "برنامه‌ریزی‌شده", Pilot: "قسمت آزمایشی"
};

export function describe(row, info) {
  const extra = {};
  const status = states[info?.status || row.tm?.st];
  if (status) extra.status = status;
  if (info?.next && info.next >= new Date().toISOString().slice(0, 10)) extra.next = info.next;
  if (info?.directors?.length) extra.directors = info.directors;
  if (info?.runtime > 0) extra.runtime = info.runtime;
  if (info?.cast?.length) extra.cast = info.cast;
  if (info?.overview) extra.ov = info.overview;
  if (row.trailer) extra.trailer = row.trailer;
  if (row.introEnd) extra.introEnd = row.introEnd;
  if (row.summary) extra.ov = row.summary;
  return extra;
}

export async function collectDetails(rows, trending) {
  const file = "catalog_details.json";
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const key = process.env.TMDB_KEY;
  if (!key || process.env.DETAIL_LIMIT === "0") return cache;
  const priority = r => (!cache[r.id] ? 3 : 0) + (trending[r.tm.m]?.month.has(r.tm.id) ? 4 : 0) +
    (r.featured ? 8 : 0) + (r.updated ? 2 : 0) + (r.tm.m === "tv" ? 1 : 0);
  const candidates = rows.filter(r => r.tm?.id && r.links.length && ["movie","tv"].includes(r.tm.m))
    .filter(r => !cache[r.id] || (Date.now() - cache[r.id].checked > (r.tm.m === "tv" ? 14 : 180) * 86400000))
    .sort((a,b) => priority(b) - priority(a)).slice(0, Number(process.env.DETAIL_LIMIT || 320));
  let errors = 0;
  let index = 0;
  async function worker() {
    while (index < candidates.length && errors < 8) {
      const row = candidates[index++];
      try {
        const url = new URL("https://api.themoviedb.org/3/" + row.tm.m + "/" + row.tm.id);
        url.search = new URLSearchParams({api_key: key, language:"fa-IR",
          append_to_response:"credits"});
        const response = await fetch(url, { signal: AbortSignal.timeout(9000) });
        if (!response.ok) { errors++; continue; }
        const data = await response.json();
        if (data.id !== row.tm.id) continue;
        cache[row.id] = {
          checked: Date.now(),
          status: data.status,
          runtime: data.runtime || cache[row.id]?.runtime,
          directors: data.credits?.crew?.filter(p => p.job === "Director").map(p => p.name) || cache[row.id]?.directors,
          next: data.next_episode_to_air?.air_date,
          cast: data.credits?.cast?.length ? data.credits.cast.slice(0,10).map(p => [p.name, p.profile_path || ""]) : cache[row.id]?.cast,
          overview: /[آ-ی]/.test(data.overview) ? data.overview : cache[row.id]?.overview
        };
      } catch { errors++; }
      await new Promise(resolve => setTimeout(resolve, 210));
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  fs.writeFileSync(file, JSON.stringify(cache));
  console.log("Title details:", Object.keys(cache).length, "errors:", errors);
  return cache;
}
