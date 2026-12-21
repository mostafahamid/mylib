// Only probe links present in this deployment. Validate the destination again after each redirect.
export async function onRequestPost({request, env, waitUntil}) {
  if (request.headers.get("content-type") !== "application/json") return new Response(null,{status:415});
  try {
    const {shard, index, url} = await request.json();
    if (!Number.isInteger(shard) || shard < 0 || shard > 9999 || !Number.isInteger(index) ||
        typeof url !== "string" || url.length > 4096) return new Response(null,{status:400});
    const key = new URL(request.url);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
    key.pathname = "/api/size/" + Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,"0")).join("");
    key.search = "";
    const hit = await caches.default.match(key.href);
    if (hit) return hit;
    const file = await env.ASSETS.fetch(new URL("/shards-" + shard + ".js",request.url).href);
    const text = await file.text();
    const data = JSON.parse(text.slice(text.indexOf("{"),text.lastIndexOf("}")+1));
    const rec = data.recs[index-data.start];
    const links = rec?.s ? rec.s.flatMap(([,eps]) => eps.flatMap(([,list]) => list)) :
      [...(rec?.d || []), ...(rec?.dub || []), rec?.alt];
    if (!links.some(l => l?.[0] === url)) return new Response(null,{status:404});
    const bytes = await probe(url);
    const response = Response.json({bytes},{headers:{"Cache-Control":"public,max-age=" + (bytes ? 86400 : 600)}});
    waitUntil(caches.default.put(key.href,response.clone()));
    return response;
  } catch { return Response.json({bytes:null}); }
}

export async function probe(raw) {
  let target = new URL(raw);
  for (let redirects = 0; redirects < 4; redirects++) {
    if (!/^https?:$/.test(target.protocol) || target.username || target.password || target.port ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(target.hostname) || /\.(local|internal|localhost)$/i.test(target.hostname)) return null;
    const response = await fetch(target.href, {redirect:"manual", signal:AbortSignal.timeout(5000),
      headers:{Range:"bytes=0-0","Accept-Encoding":"identity"}});
    const h = response.headers;
    await response.body?.cancel();
    if ([301,302,303,307,308].includes(response.status) && h.has("location")) {
      target = new URL(h.get("location"),target);
      continue;
    }
    if (!/^(video\/|application\/(octet-stream|x-matroska|force-download|download|mp4))/i.test(h.get("content-type") || "") &&
        !/attachment/i.test(h.get("content-disposition") || "")) return null;
    if (/^(text\/|application\/(?:json|xml))/i.test(h.get("content-type") || "")) return null;
    const bytes = Number(response.status === 206 ? h.get("content-range")?.match(/\/(\d+)$/)?.[1] :
      response.status === 200 ? h.get("content-length") : null);
    return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
  }
  return null;
}
