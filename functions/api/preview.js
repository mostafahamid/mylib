// The index contains public US Apple TV title pages, never full-length video URLs.
import index from "../../preview-index.json" with { type: "json" };

import verified from "../../previews.json" with { type: "json" };

export function previewFromPage(html, year, path, code) {
  const meta = name => html.match(new RegExp('(?:property|name)="' + name + '" content="([^"]+)"'))?.[1];
  if (meta("apple:content_id") !== "umc.cmc." + code) return null;
  const type = meta("og:type");
  if (path.startsWith("movie/") ? type !== "video.movie" : type !== "Show") return null;
  if (Number(html.match(/"datePublished"\s*:\s*"(\d{4})-/)?.[1]) !== year) return null;
  const src = meta("og:video")?.replaceAll("&amp;", "&");
  if (!/^https:\/\/play-edge\.itunes\.apple\.com\/WebObjects\/MZPlayLocal\.woa\/hls\/(?:subscription\/)?playlist\.m3u8\?/.test(src)) return null;
  return src;
}

export async function onRequestGet({request, waitUntil}) {
  const id = new URL(request.url).searchParams.get("id");
  if (Object.hasOwn(verified,id)) return Response.json({src:verified[id]});
  if (!Object.hasOwn(index,id)) return Response.json({src:null});
  const key = new URL("/api/preview",request.url);
  key.searchParams.set("id",id);
  const hit = await caches.default.match(key.href);
  if (hit) return hit;
  const [year,candidates] = index[id];
  const matches = new Set();
  let failed = false;
  const signal = AbortSignal.timeout(8500);
  await Promise.all(candidates.map(async ([path,code]) => {
    try {
      const res = await fetch("https://tv.apple.com/us/" + path + "/umc.cmc." + code, {signal,redirect:"manual"});
      if (!res.ok) { failed = true; return; }
      const src = previewFromPage(await res.text(),year,path,code);
      if (src) matches.add(src);
    } catch { failed = true; }
  }));
  const src = matches.size === 1 ? [...matches][0] : null;
  if (!src && failed) return Response.json({src:null},{status:503});
  const response = Response.json({src},{headers:{"Cache-Control":"public, max-age=21600"}});
  waitUntil(caches.default.put(key.href,response.clone()));
  return response;
}
