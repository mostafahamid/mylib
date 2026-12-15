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
  if (info?.cast?.length) extra.cast = info.cast;
  if (info?.trailer) extra.trailer = info.trailer;
  if (row.trailer) extra.trailer = row.trailer;
  if (row.introEnd) extra.introEnd = row.introEnd;
  if (row.summary) extra.ov = row.summary;
  return extra;
}

export async function collectDetails(rows, trending) {
  const file = ".tmp-details.json";
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const key = process.env.TMDB_KEY;
  if (!key || process.env.DETAIL_LIMIT === "0") return cache;
  const priority = r => (trending[r.tm.m]?.month.has(r.tm.id) ? 4 : 0) +
    (r.featured ? 8 : 0) + (r.updated ? 2 : 0) + (r.tm.m === "tv" ? 1 : 0);
  const candidates = rows.filter(r => r.tm?.id && r.links.length && ["movie","tv"].includes(r.tm.m))
    .filter(r => !cache[r.id] || (r.tm.m === "tv" && Date.now() - cache[r.id].checked > 7 * 86400000))
    .sort((a,b) => priority(b) - priority(a)).slice(0, Number(process.env.DETAIL_LIMIT || 160));
  let errors = 0;
  let index = 0;
  async function worker() {
    while (index < candidates.length && errors < 8) {
      const row = candidates[index++];
      try {
        const url = new URL("https://api.themoviedb.org/3/" + row.tm.m + "/" + row.tm.id);
        url.search = new URLSearchParams({api_key: key, language:"fa-IR",
          append_to_response:"credits,videos", include_video_language:"en,fa,null"});
        const response = await fetch(url, { signal: AbortSignal.timeout(9000) });
        if (!response.ok) { errors++; continue; }
        const data = await response.json();
        if (data.id !== row.tm.id) continue;
        const trailer = data.videos?.results?.find(v =>
          v.type === "Trailer" && v.site === "YouTube" && /^[\w-]{11}$/.test(v.key));
        cache[row.id] = {
          checked: Date.now(),
          status: data.status,
          next: data.next_episode_to_air?.air_date,
          cast: data.credits?.cast?.slice(0,10).map(p => [p.name, p.profile_path || ""]),
          trailer: trailer && "https://www.youtube.com/watch?v=" + trailer.key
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
