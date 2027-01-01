import fs from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export function eligible(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.port && !u.username && !u.password &&
      /^(?:[a-z0-9-]+\.abrtech\.top|d\.tarahipro\.ir|zardfilm\.upera\.tv|[a-z0-9-]+\.gapfilm\.ir)$/i.test(u.hostname);
  } catch { return false; }
}

export async function inspect(url, request = fetch) {
  if (!eligible(url)) return "unknown";
  let res;
  try {
    const options = {redirect:"manual", signal:AbortSignal.timeout(6000),
      headers:{Range:"bytes=0-127","Accept-Encoding":"identity"}};
    for (let hop=0; hop<=3; hop++) {
      res = await request(url, options);
      if (![301,302,303,307,308].includes(res.status)) break;
      const location = res.headers.get("location");
      if (!location || hop === 3) return "unknown";
      const next = new URL(location,url);
      if (next.protocol !== "https:" || next.username || next.password || next.port ||
          !(eligible(next.href) || /^[a-z0-9-]+\.\d+\.ir\.cdn\.ir$/i.test(next.hostname))) return "unknown";
      await res.body?.cancel();
      url = next.href;
    }
    if ([404,410].includes(res.status)) return "missing";
    if (res.status !== 206 || !/^bytes 0-127\/\d+$/.test(res.headers.get("content-range") || "") ||
        res.headers.get("content-length") !== "128") return "unknown";
    const bytes = new Uint8Array(await res.arrayBuffer());
    const magic = String.fromCharCode(...bytes.slice(4,8));
    if (magic === "ftyp" || new DataView(bytes.buffer).getUint32(0) === 0x1a45dfa3) return "video";
  } catch { /* timeouts, regional restrictions and server errors are inconclusive */ }
  finally { if (res?.body && !res.bodyUsed) await res.body.cancel().catch(()=>{}); }
  return "unknown";
}

const file = "catalog_health.json";
const hash = url => createHash("sha256").update(url).digest("hex");
export function health() {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,"utf8")) : {cursor:0,missing:{}};
}

export function unavailable(state) {
  if (!Object.values(state.missing).some(n => n >= 2)) return () => false;
  return url => state.missing[hash(url)] >= 2;
}

async function run() {
  const urls = new Set();
  for (const name of fs.readdirSync("site").filter(s=>/^shards-\d+\.js$/.test(s)).sort()) {
    const s = fs.readFileSync("site/"+name,"utf8");
    const {recs} = JSON.parse(s.slice(s.indexOf(",")+1,s.lastIndexOf(");")));
    for (const r of recs) {
      for (const link of [...r.d||[],...r.dub||[],r.alt]) if (link) urls.add(link[0]);
      for (const [,eps] of r.s||[]) for (const [,links] of eps) for (const [url] of links) urls.add(url);
    }
  }
  // Spread each batch over providers rather than testing a single host.
  const paused = process.env.PAUSE_ZARDFILM === "1" || fs.existsSync(".pause-zardfilm");
  const pool = [...urls].filter(eligible)
    .filter(url=>!paused || /^[a-z0-9-]+\.abrtech\.top$/i.test(new URL(url).hostname))
    .map(url=>[hash(url),url])
    .sort(([a],[b])=>a<b?-1:a>b?1:0).map(pair=>pair[1]);
  if (!pool.length) return;
  const state = health();
  const size = Math.min(pool.length, Number(process.env.CHECK_LIMIT || 600));
  const stats = {video:0,missing:0,unknown:0};
  const batch = new Set(pool.filter(url=>state.missing[hash(url)] === 1).slice(0,100));
  for (let i=0;i<size;i++) batch.add(pool[(state.cursor+i)%pool.length]);
  const queue = [...batch];
  async function worker() {
    while (queue.length) {
      const url = queue.pop(), key = hash(url), result = await inspect(url);
      stats[result]++;
      if (result === "missing") state.missing[key] = (state.missing[key]||0)+1;
      if (result === "video") delete state.missing[key];
      await new Promise(resolve=>setTimeout(resolve,200));
    }
  }
  await Promise.all(Array.from({length:4},worker));
  console.log("eligible:",pool.length,"checked:",batch.size,stats);
  state.cursor = (state.cursor+size)%pool.length;
  fs.writeFileSync(file,JSON.stringify(state,null,2)+"\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
