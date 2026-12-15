// Cross-source pairs reviewed for title, medium and season. Never synthesize file paths.
import fs from "node:fs";
const pairs = JSON.parse(fs.readFileSync("link_matches.json", "utf8"));

export async function inspectVideo(url) {
  let res;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.port || u.username || u.password ||
        !/^[a-z0-9-]+\.abrtech\.top$/i.test(u.hostname)) return false;
    res = await fetch(url, {redirect:"error", signal:AbortSignal.timeout(6000),
      headers:{Range:"bytes=0-127","Accept-Encoding":"identity"}});
    if (res.status !== 206 || !res.body) return false;
    const match = /^bytes 0-127\/(\d+)$/.exec(res.headers.get("content-range") || "");
    if (!match || Number(match[1]) < 30000000 || Number(res.headers.get("content-length")) !== 128) return false;
    const header = new Uint8Array(await res.arrayBuffer());
    return header.length === 128 && header[0] === 0x1a && header[1] === 0x45 &&
      header[2] === 0xdf && header[3] === 0xa3;
  } catch { return false; }
  finally { if (res?.body && !res.bodyUsed) await res.body.cancel().catch(()=>{}); }
}

export async function recoverLinks(rows, sources, overrides, probe = inspectVideo) {
  const sourcesByUrl = new Map(sources.map(s=>[s.url,s]));
  const targets = rows.filter(r=>!r.links.length && r.match);
  let current=0, restored=0, checked=0;
  async function worker() {
    while (current < targets.length) {
      const row = targets[current++];
      const [path, restriction] = pairs[row.match];
      const key = "https://www.f2mland.top" + path;
      if (overrides[key]?.hidden || overrides[key]?.links || overrides[row.match]?.links) continue;
      const candidates = new Map();
      for (const d of sourcesByUrl.get(key)?.downloads || []) {
        const name = d.url?.split("?")[0].split("/").pop() || "";
        if (!/\.mkv$/i.test(name) || !/Farsi[._-]Dub(?:bed)?\b|Hard[._-]?Sub/i.test(name)) continue;
        const episode = name.match(/S\d+E\d+/i)?.[0].toUpperCase();
        if (path.startsWith("/series/") && !episode) continue;
        if (restriction && !restriction.split("|").some(k=>episode ? episode.startsWith(k+"E") : name.includes(k))) continue;
        const id = episode || "movie";
        if (!candidates.has(id) || /720p/i.test(name)) candidates.set(id,d);
      }
      let failed=0;
      for (const d of [...candidates.values()].slice(0,100)) {
        checked++;
        if (await probe(d.url)) {
          row.links.push({u:d.url,q:d.quality || "",l:d.label || "",s:0,explicit:true});
        } else if (++failed >= 2) break;
        await new Promise(resolve=>setTimeout(resolve,300));
      }
      if (row.links.length) restored++;
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  console.log("Matched titles:",targets.length,"file probes:",checked,"restored:",restored);
  return restored;
}
export function matchSource(source) {return Object.hasOwn(pairs,source) ? source : undefined;}
