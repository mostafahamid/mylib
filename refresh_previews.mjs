// Incremental checks run only during the archive refresh. The Pages endpoint
// can still resolve other indexed titles on demand.
import fs from "node:fs";
import index from "./preview-index.json" with { type: "json" };
import previews from "./previews.json" with { type: "json" };
import { previewFromPage } from "./functions/api/preview.js";

export async function playlistAvailable(src) {
  const response = await fetch(src, {signal:AbortSignal.timeout(8000), redirect:"error"});
  return response.ok && (await response.text()).trimStart().startsWith("#EXTM3U");
}

export async function refreshPreviews(rows, limit) {
  const file = "preview_checks.json";
  const checks = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,"utf8")) : {};
  const expires = Date.now() - 30 * 86400000;
  const eligible = rows.filter(r => r.links.length && index[r.id]?.[0] === r.y &&
    !previews[r.id] && !(checks[r.id] > expires));
  const rank = r => (r.featured ? 100 : 0) + (r.specialMask & 56 ? 20 : 0) + (r.tm?.r || 0);
  const batch = eligible.sort((a,b) => rank(b) - rank(a)).slice(0,limit);
  let added = 0, failures = 0;
  for (const {id} of batch) {
    if (failures >= 8) break;
    const [year,candidates] = index[id];
    const results = new Set();
    try {
      for (const [path,code] of candidates) {
        await new Promise(resolve => setTimeout(resolve,400));
        const page = await fetch("https://tv.apple.com/us/" + path + "/umc.cmc." + code,
          {signal:AbortSignal.timeout(9000),redirect:"manual"});
        if (page.status === 429) return save();
        if (page.status === 404) continue;
        if (!page.ok) throw Error("Page unavailable");
        const src = previewFromPage(await page.text(),year,path,code);
        if (src) results.add(src);
      }
      if (results.size === 1 && await playlistAvailable([...results][0])) {
        previews[id] = [...results][0];
        delete checks[id];
        added++;
      } else checks[id] = Date.now();
    } catch { failures++; }
  }
  save();
  function save() {
    fs.writeFileSync(file,JSON.stringify(checks,null,1));
    if (added) fs.writeFileSync("previews.json",JSON.stringify(previews,null,2));
    console.log("New preview playlists:",added,"request failures:",failures);
  }
}
