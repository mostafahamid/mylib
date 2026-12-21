// Fixed HTTP sources for HTTPS clients. The caller cannot supply a destination.
import "../../site/teaser-list.js";
const sources = globalThis.MYLIP_TEASERS.map(t => t[2]);
export async function onRequest({request}) {
  const id = new URL(request.url).searchParams.get("id");
  if (!/^[0-2]$/.test(id) || !["HEAD","GET"].includes(request.method)) return new Response(null,{status:404});
  const range = request.headers.get("range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return new Response(null,{status:416});
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const r = await fetch(sources[id], {method:request.method,redirect:"manual",
      headers:range ? {Range:range} : {}, signal:controller.signal});
    if (![200,206].includes(r.status) || !/^(video\/mp4|application\/octet-stream)/i.test(r.headers.get("content-type") || "")) {
      await r.body?.cancel();
      return new Response(null,{status:502});
    }
    const headers = new Headers({"Content-Type":"video/mp4","X-Content-Type-Options":"nosniff"});
    for (const k of ["Content-Range","Content-Length","Accept-Ranges","Last-Modified","ETag"])
      if (r.headers.has(k)) headers.set(k,r.headers.get(k));
    return new Response(r.body,{status:r.status,headers});
  } catch { return new Response(null,{status:502}); }
  finally { clearTimeout(timer); }
}
