import fs from "node:fs";
import {pathToFileURL} from "node:url";
import reel from "./f2mreel_lib.js";
import media from "./source_media.cjs";

// Reviewed source path, IMDb identity, destination and superseded catalog rows.
// Several legacy rows have an unrelated TMDB id or are season-only placeholders.
export const matches = [
  ["/52801/k-o-2025/","tt36240772","movie:1450599","movie:1518057"],
  ["/5628/snow-white-and-the-huntsman-2012/","tt1735898","movie:58595"],
  ["/5804/the-mechanic-2011/","tt0472399","movie:27582"],
  ["/65031/the-big-fake-2026/","tt36741457","movie:1443762","movie:1664449"],
  ["/89602/the-journey-to-gyeong-ju-2025/","tt38814489","movie:1235769","movie:1414731"],
  ["/49415/wild-diamond-2024/","tt28319139","movie:1108336","movie:1605576"],
  ["/8364/swades-2004/","tt0367110","movie:15774","local:534279373d760316c77a"],
  ["/93219/undisputed-2-last-man-standing-2006/","tt0443676","movie:15255","local:955a9daea4be8a5edb7f"],
  ["/series/halef/","tt38411336","tv:298629","local:8f662be4d599b1ce1edb"],
  ["/series/daredevil-series/","tt3322312","tv:61889","tv:17572"],
  ["/series/agents-of-s-h-i-e-l-d/","tt2364582","tv:1403","local:6aeeeefa42fb5849b225"],
  ["/series/the-bridge/","tt1733785","tv:45016","tv:47141"],
  ["/series/the-dead-girls/","tt31219594","tv:246485","tv:1475"],
  ["/series/yeralti/","tt39222526","tv:309328","local:0cf9768226a21653e950"],
  ["/series/hercai/","tt9721776","tv:87623","local:3ffcb76850f5360b911b"],
  ["/series/yargi/","tt12979628","local:d8b0b834b2b340740af6","tv:335526"],
  ["/series/the-head/","tt8290362","local:a2ae6031a6210c6e9373","tv:250183"],
  ["/series/dare-to-love-me/","tt32029324","local:b54fe3ec0cec0abdd178","tv:243691"],
  ["/series/house-of-the-dragon/","tt11198330","tv:94997","local:e1b75d1804073b65f9f1","local:885c87ca2a5b6d111641"],
  ["/series/the-wheel-of-time/","tt7462410","tv:71914","movie:995980","movie:630737","local:d7280a6acebe306bec4d"],
  ["/series/the-bear-series/","tt14452776","tv:136315","movie:48819"],
  ["/series/the-boys-2018/","tt1190634","tv:76479","movie:16241"],
  ["/series/the-crown/","tt4786824","tv:65494","movie:804979"],
  ["/series/silo/","tt14688458","local:d3d384599a90d04d80fe","movie:648412"],
  ["/series/you/","tt7335184","local:7298a5d21e26b3ff3b9f","local:c7108ac002ccdf097f61"],
  ["/3984/a-score-to-settle-2019/","tt3758162","movie:500922"],
  ["/88053/the-exorcist-martyrs-2027/","","movie:1297467"],
  ["/series/house-of-ashur/","","tv:240459"]
];
const base = "https://www.f2mreel.top";
const file = "reel_restored.json";
export function extractPage(html, imdb) {
  const found = html.match(/imdb\.com\/title\/(tt\d+)/i)?.[1];
  if (imdb && found !== imdb) return null;
  const excerpt = html.match(/<div class="entry-excerpt[^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const poster = html.match(/<figure class="entry-poster">\s*<img[^>]*src="([^"]+)"/i)?.[1];
  if (!excerpt || !poster) return null;
  const path = new URL(poster,base).pathname.replace(/-\d+x\d+(\.\w+)$/, "$1");
  if (!path.startsWith("/wp-content/uploads/")) return null;
  const summary = reel.cleanText(excerpt).replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(+n));
  if (!/[آ-ی]/.test(summary) || summary.length < 35 || /خرید اشتراک|لینک مستقیم/.test(summary)) return null;
  const downloads = reel.extractReelDownloads(html).downloads.filter(d =>
    /^https:\/\/[^/]+\/.*\.(mkv|mp4|webm|m4v)(?:\?|$)/i.test(d.url) && !media.isTrailer(d.url));
  return {imdb:found || "",image:base+path,summary,downloads};
}

async function refresh() {
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,"utf8")) : {};
  for (const [path,imdb] of matches) {
    try {
      const res = await fetch(base+path,{signal:AbortSignal.timeout(15000)});
      if (!res.ok) throw Error(`HTTP ${res.status}`);
      const html = await res.text();
      if (!imdb && !html.includes(path.includes("ashur") ? "House of Ashur" : "The Exorcist: Martyrs"))
        throw Error("unverified title");
      const page = extractPage(html,imdb);
      if (!page) throw Error("unverified page");
      if (cache[path]?.downloads.length && !page.downloads.length) continue;
      const old = cache[path]?.downloads || [];
      const urls = new Set(page.downloads.map(d=>d.url.split("?v=")[0]));
      page.downloads.push(...old.filter(d=>!urls.has(d.url.split("?v=")[0])));
      cache[path] = page;
      console.log(path,page.downloads.length);
    } catch (e) { console.warn(path,e.message); }
  }
  fs.writeFileSync(file, JSON.stringify(cache,null,2)+"\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await refresh();
