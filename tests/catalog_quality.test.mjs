import test from "node:test";
import assert from "node:assert/strict";
import { extraEpisodes, hasGap, mergeCards } from "../catalog_quality.mjs";
import { inspect, unavailable } from "../check_catalog.mjs";
import { createHash } from "node:crypto";
import { extractPage } from "../reel_restore.mjs";

test("archive import checks page identity and uses the Persian story and original poster",()=>{
  const html=`<a href="https://imdb.com/title/tt12345/"></a>
    <figure class="entry-poster"><img src="https://images.example/wp-content/uploads/p-360x480.jpg"></figure>
    <div class="entry-excerpt"><p>داستان دو دوست که برای یافتن گنج راهی سفری طولانی می‌شوند.</p></div>`;
  assert.equal(extractPage(html,"tt99999"),null);
  assert.equal(extractPage("<title>پروفایل کاربری</title>",""),null);
  const page=extractPage(html,"tt12345");
  assert.equal(page.image,"https://www.f2mreel.top/wp-content/uploads/p.jpg");
  assert.match(page.summary,/^داستان دو دوست/);
  assert.deepEqual(page.downloads,[]);
});

test("only explicit episode numbers and short filename ranges count", () => {
  assert.deepEqual(extraEpisodes("x/S01E01E03.mkv",1,1),[3]);
  assert.deepEqual(extraEpisodes("x/S05E11-13.720p.mkv",5,11),[12,13]);
  assert.deepEqual(extraEpisodes("x/S01E01-720p.mkv",1,1),[]);
  assert.deepEqual(extraEpisodes("x/S01E01E02.mkv",2,1),[]);
  assert.deepEqual(extraEpisodes("x/S01E01.mkv?v=S01E01E02",1,1),[]);
  const rows = [1,3].map(episode=>({season:1,episode,url:`S01E0${episode}.mkv`}));
  assert.equal(hasGap(rows),true);
  rows[0].url="S01E01E02.mkv";
  assert.equal(hasGap(rows),false);
});

test("reviewed merges keep alternate links and do not collapse other TMDB ids", () => {
  const row = (id,url,ep=1) => ({id,links:[{u:url}],cur:{episodic:true,seasons:[[1,[[ep,[[url,"720p"]]]]]]}});
  const merged = mergeCards([row("tv:1","a"),row("local:b","b"),row("local:c","c",2),row("tv:2","d")],
    {show:["tv:1","local:b","local:c","tv:2"]});
  assert.equal(merged.length,2);
  assert.deepEqual(merged[0].cur.seasons[0][1],[[1,[["a","720p"],["b","720p"]]],[2,[["c","720p"]]]]);
});

test("unavailable requires repeated missing responses; network errors stay unknown",async()=>{
  const url="https://d.tarahipro.ir/test.mkv";
  const key=createHash("sha256").update(url).digest("hex");
  assert.equal(unavailable({missing:{[key]:1}})(url),false);
  assert.equal(unavailable({missing:{[key]:2}})(url),true);
  assert.equal(await inspect(url,async()=>new Response(null,{status:404})),"missing");
  assert.equal(await inspect(url,async()=>new Response(null,{status:403})),"unknown");
  assert.equal(await inspect(url,async()=>{throw Error("offline")}),"unknown");
  const data = new Uint8Array(128);
  data.set([26,69,223,163]);
  const video=async()=>new Response(data,{status:206,headers:{"content-length":"128","content-range":"bytes 0-127/90000000"}});
  assert.equal(await inspect(url,video),"video");
  assert.equal(await inspect("https://example.org/test.mkv",video),"unknown");
});
