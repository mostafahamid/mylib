import fs from "node:fs";
import {normKey, searchName} from "./tmdb_util.js";

// Supplemental lookups never change the identity, poster, or links of a title.
export function storyQuery(title) {
  const stripped = title.replace(/فصل\s*(?:[۰-۹\d]+|اول|دوم|سوم|چهارم|پنجم|ششم|هفتم|هشتم|نهم|دهم)(?:\s*(?:تا|و|,|،)\s*[۰-۹\d]+)*/g, " ")
    .replace(/(?:زیرنویس|دوبله|رایگان|کامل).*/g, " ").replace(/\b(?:19|20)\d{2}\b/g, " ");
  return searchName(stripped.trim());
}

export function uniqueMatch(items, query, year) {
  const exact = items.filter(item =>
    [item.title,item.name,item.original_title,item.original_name].some(t => t && normKey(t) === normKey(query)) &&
    (!year || Number((item.release_date || item.first_air_date || "").slice(0,4)) === year));
  return exact.length === 1 ? exact[0] : null;
}

export async function fillStories(rows, saved) {
  const file = "story_lookup.json";
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,"utf8")) : {};
  const missing = [];
  for (const row of rows) {
    if (row.summary || row.tm?.ov || saved[row.id] || saved[row.t]) continue;
    const known = cache[row.id];
    if (known?.text) row.summary = known.text;
    else if (!known || Date.now() - known.checked > 30 * 86400000) missing.push(row);
  }
  const key = process.env.TMDB_KEY;
  if (!key || !missing.length) return;
  const limit = Number(process.env.STORY_LIMIT || 120);
  let errors = 0, found = 0;
  for (const row of missing.slice(0,limit)) {
    if (errors >= 5) break;
    const media = row.tm?.m || (row.episodes || row.type === "series" ? "tv" : "movie");
    const query = storyQuery(row.t);
    if (!row.tm?.id && query.length < 2) continue;
    try {
      let text = "";
      for (const language of ["fa-IR","en-US"]) {
        const path = row.tm?.id ? media + "/" + row.tm.id : "search/" + media;
        const params = new URLSearchParams({language,api_key:key});
        if (!row.tm?.id) {
          params.set("query",query);
          if (row.y) params.set(media === "tv" ? "first_air_date_year" : "year", row.y);
        }
        const res = await fetch("https://api.themoviedb.org/3/" + path + "?" + params, {signal:AbortSignal.timeout(7000)});
        if (!res.ok) throw Error();
        const data = await res.json();
        if (row.tm?.id && data.id !== row.tm.id) break;
        const match = row.tm?.id ? data : uniqueMatch(data.results || [], query, row.y);
        text = match?.overview?.trim() || "";
        if (text) break;
      }
      cache[row.id] = {checked:Date.now(),text};
      if (text) { row.summary = text; found++; }
    } catch { errors++; }
    await new Promise(resolve => setTimeout(resolve,250));
  }
  fs.writeFileSync(file,JSON.stringify(cache,null,1));
  console.log("Supplemental stories:",found,"lookup failures:",errors);
}

// Translate only public synopses. A failed request must never replace the original.
export async function translateStories(rows, saved, limit) {
  let added = 0, errors = 0, attempts = 0;
  for (const row of rows) {
    if (attempts >= limit || errors >= 4) break;
    const text = row.summary || row.tm?.ov;
    if (!text || saved[row.id] || saved[row.t] || /[آ-ی]/.test(text) || text.length > 1800) continue;
    attempts++;
    try {
      const params = new URLSearchParams({client:"gtx",sl:"auto",tl:"fa",dt:"t",q:text});
      const res = await fetch("https://translate.googleapis.com/translate_a/single?" + params,
        {signal:AbortSignal.timeout(9000)});
      if (res.status === 429) break;
      if (!res.ok) throw Error("Translation unavailable");
      const result = (await res.json())[0].map(part => part[0]).join("").trim();
      if (!/[آ-ی]/.test(result) || result.length < text.length * .35) throw Error("Incomplete translation");
      saved[row.id] = result;
      added++;
    } catch { errors++; }
    await new Promise(resolve => setTimeout(resolve,700));
  }
  if (added) fs.writeFileSync("stories_fa.json",JSON.stringify(saved,null,1));
  console.log("Persian translations:",added,"failed:",errors);
}
