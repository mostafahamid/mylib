import test from "node:test";
import assert from "node:assert/strict";
import {probe,onRequestPost} from "../functions/api/size.js";
import {onRequest} from "../functions/api/teaser.js";
import {uniqueMatch,storyQuery} from "../story_lookup.mjs";
import metadata from "../source_media.cjs";
import zard from "../zardfilm_lib.js";

test("size uses full Content-Range, never a one-byte partial length or an HTML error",async t => {
  const url = "https://example.org/movie.mp4";
  const mock = t.mock.method(globalThis,"fetch",async () => new Response("x",{status:206,
    headers:{"Content-Type":"video/mp4","Content-Length":"1","Content-Range":"bytes 0-0/873494823"}}));
  assert.equal(await probe(url),873494823);
  mock.mock.mockImplementation(async () => new Response("x",{status:206,
    headers:{"Content-Type":"video/mp4","Content-Length":"1"}}));
  assert.equal(await probe(url),null);
  mock.mock.mockImplementation(async () => new Response("x",{headers:{"Content-Type":"text/html","Content-Length":"222"}}));
  assert.equal(await probe(url),null);
  mock.mock.mockImplementation(async () => new Response(null,{headers:{"Content-Type":"video/mp4","Content-Length":"2097152000"}}));
  assert.equal(await probe(url),2097152000);
});

test("only a URL from the specified record can be probed",async t => {
  globalThis.caches = {default:{match:async()=>undefined,put:async()=>{}}};
  t.after(()=>delete globalThis.caches);
  const url = "https://example.org/video.mkv";
  const data = {start:150,recs:[{s:[[1,[[1,[[url,"720p","hard",0]]]]]]}]};
  const env = {ASSETS:{fetch:async()=>new Response("window.LIB_SHARD(1,"+JSON.stringify(data)+");")}};
  const mock = t.mock.method(globalThis,"fetch",async () => new Response(null,{headers:{"Content-Type":"video/mp4","Content-Length":"2097152000"}}));
  const request = link => new Request("https://example.org/api/size",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({shard:1,index:150,url:link})});
  assert.equal((await onRequestPost({request:request(url+"?other"),env})).status,404);
  assert.equal(mock.mock.callCount(),0);
  const response = await onRequestPost({request:request(url),env,waitUntil:()=>{}});
  assert.equal((await response.json()).bytes,2097152000);
});

test("teaser streams preserve range and reject arbitrary destinations",async t => {
  const mock = t.mock.method(globalThis,"fetch",async (url,options) => {
    assert.match(url,/\/tizer\/Self%20Custody/);
    assert.equal(options.headers.Range,"bytes=2-5");
    return new Response("clip",{status:206,headers:{"content-type":"video/mp4","content-range":"bytes 2-5/12"}});
  });
  const request = id => new Request("https://example.org/api/teaser?id="+id,{headers:{range:"bytes=2-5"}});
  assert.equal((await onRequest({request:request("https://example.org")})).status,404);
  const response=await onRequest({request:request(2)});
  assert.equal(response.status,206);
  assert.equal(response.headers.get("content-range"),"bytes 2-5/12");
  assert.equal(await response.text(),"clip");
  assert.equal(mock.mock.callCount(),1);
});

test("separate direct trailers and source stories from full movies",()=>{
  const story = "در شهری دورافتاده، پسر جوانی در جست‌وجوی خانواده‌اش وارد جنگلی ناشناخته می‌شود.";
  assert.deepEqual(metadata.extractMedia('<p>خلاصه داستان: '+story+'</p><video src="https://cdn.example.org/Sky.High.Trailer.mp4">'),
    {summary:story,trailer:"https://cdn.example.org/Sky.High.Trailer.mp4"});
  assert.equal(metadata.isTrailer("https://cdn.example.org/Movie.720p.mp4"),false);
  assert.equal(metadata.isTrailer("https://cdn.example.org/Movie%20Trailer.mp4?x=1"),true);
  assert.equal(storyQuery("The Gift فصل 1 تا 3"),"The Gift");
  const items=[{name:"The Gift",first_air_date:"2019-01-01"},{name:"The Gift",first_air_date:"2020-01-01"}];
  assert.equal(uniqueMatch(items,"The Gift",0),null);
  assert.equal(uniqueMatch(items,"The Gift",2019),items[0]);
});

test("episode version metadata survives parsing even for an opaque URL",()=>{
  for (const [tag,label] of [["nosub","nosub"],["sub","زیرنویس"],["hardsub","hardsub"],["dub",""],["other",""]]) {
    const html = '<section class="zdl-box zdl-v-'+tag+'"><div class="zdl-ep"><span class="zdl-en"><b>1</b></span><a class="zdl-qs" href="https://example.org/1.mkv">720p</a></div></section>';
    const [l] = zard.extractDownloads(html);
    assert.equal(l.label,label);
    assert.equal(l.dub,Number(tag==="dub"));
  }
});

import {previewFromPage, onRequestGet} from "../functions/api/preview.js";

test("Apple TV preview matches the title identifier, type and year", () => {
  const src = "https://play-edge.itunes.apple.com/WebObjects/MZPlayLocal.woa/hls/playlist.m3u8?a=1&id=2";
  const html = '<meta name="apple:content_id" content="umc.cmc.test"><meta property="og:type" content="video.movie">' +
    '<meta property="og:video" content="' + src.replace("&","&amp;") + '"><script>{"datePublished":"2014-11-07"}</script>';
  assert.equal(previewFromPage(html,2014,"movie/interstellar","test"),src);
  assert.equal(previewFromPage(html,2015,"movie/interstellar","test"),null);
  assert.equal(previewFromPage(html,2014,"show/interstellar","test"),null);
  assert.equal(previewFromPage(html,2014,"movie/interstellar","other"),null);
  assert.equal(previewFromPage(html.replace("play-edge.itunes.apple.com","example.com"),2014,"movie/interstellar","test"),null);
});

test("unrecognized titles never redirect to a supplied URL or to a feature film",async () => {
  const request = new Request("https://example.org/api/preview?id=https://example.org/movie.mp4");
  assert.deepEqual(await (await onRequestGet({request})).json(),{src:null});
});

import {describe} from "../catalog_details.mjs";
import {playlistAvailable} from "../refresh_previews.mjs";
import {readFileSync} from "node:fs";
import known from "../previews.json" with {type:"json"};
import sources from "../preview-index.json" with {type:"json"};

test("reject unavailable playlists and HTML responses", async t => {
  const mock = t.mock.method(globalThis,"fetch",async () => new Response("#EXTM3U\n#EXT-X-STREAM-INF"));
  assert.equal(await playlistAvailable("https://example.org/trailer.m3u8"),true);
  mock.mock.mockImplementation(async () => new Response("#EXTM3U",{status:403}));
  assert.equal(await playlistAvailable("https://example.org/trailer.m3u8"),false);
  mock.mock.mockImplementation(async () => new Response("<html>Sign in</html>"));
  assert.equal(await playlistAvailable("https://example.org/trailer.m3u8"),false);
});

test("saved title details survive offline builds and preserve a curated summary", () => {
  const info = {cast:[["نام",""]],directors:["کارگردان"],runtime:92,overview:"متن منبع",next:"2000-01-01"};
  const extra = describe({summary:"خلاصهٔ فارسی"},info);
  assert.deepEqual(extra,{cast:info.cast,directors:info.directors,runtime:92,ov:"خلاصهٔ فارسی"});
});

test("home teasers reference their own title, artwork, year and playlist", () => {
  const lines = readFileSync(new URL("../site/data-index.js",import.meta.url),"utf8").trim().split(/\r?\n/);
  const get = key => JSON.parse(lines.find(line => line.startsWith("window.LIB_"+key+"=")).split(/^[^=]*=/)[1].slice(0,-1));
  const rows = get("INDEX");
  const featured = get("FEATURED");
  const clips = get("CLIPS");
  assert.ok(featured.length && clips.length);
  const seen = new Set();
  for (const item of [...featured,...clips]) {
    const row = rows[item.i];
    assert.ok(row[5] && !seen.has(row[12]));
    seen.add(row[12]);
    if (!item.preview && !clips.includes(item)) continue;
    const raw = readFileSync(new URL("../site/shards-"+row[6]+".js",import.meta.url),"utf8");
    const data = JSON.parse(raw.slice(raw.indexOf("{"),raw.lastIndexOf("}")+1));
    const rec = data.recs[item.i-data.start];
    assert.equal(item.b,rec.b);
    assert.equal(item.preview,rec.preview);
    assert.equal(item.preview,known[row[12]]);
    assert.equal(row[1],sources[row[12]][0]);
    assert.match(item.preview,/^https:\/\/play-edge\.itunes\.apple\.com\/.+playlist\.m3u8\?/);
  }
});

import {runInNewContext} from "node:vm";
import {directMatch,exactPreview} from "../trailer_import.mjs";

test("trailer imports reject other titles, years, formats, and full episodes",()=>{
  const row=["سیاره سبز The Green Planet 2022",2022];
  row[12]="tv:123";
  row[15]="The Green Planet";
  const page="https://www.doostihaa.com/post/1400/10/30/the-green-planet-2022.html";
  const src="https://dl.irdanlod.top/Teaser/The.Green.Planet.2022.Trailer.mp4";
  assert.ok(directMatch(row,src,page,2022));
  assert.ok(directMatch(row,src,page.replace("2022.html","2022-2025.html"),2022));
  assert.ok(!directMatch(row,src,page.replace("2022.html","2022-2020.html"),2022));
  const film=row.slice();
  film[12]="movie:123";
  assert.ok(!directMatch(film,src,page.replace("2022.html","2022-2025.html"),2022));
  assert.ok(!directMatch(row,src.replace("Trailer","S01E01"),page,2022));
  assert.ok(!directMatch(row,src.replace("Green","Blue"),page,2022));
  assert.ok(!directMatch(row,src,page.replace("2022","2020"),2022));
  assert.ok(!directMatch(row,src.replace("dl.","other."),page,2022));
  assert.ok(exactPreview(row,[2022,[["show/the-green-planet","abc"]]]));
  assert.ok(!exactPreview(row,[2022,[["movie/the-green-planet","abc"]]]));
  assert.ok(!exactPreview(row,[2022,[["show/the-green-planet","abc"],["show/planet","def"]]]));
});

test("the selected dubbed MP4 download remains playable without a file extension", () => {
  const window = {};
  runInNewContext(readFileSync(new URL("../site/lib.js",import.meta.url),"utf8"),{window,URL});
  const {isPlayable,watchUrl} = window.LIB;
  const url = "https://cdn.gapfilm.ir/download/ZARDFILM/123?season=1&episode=2&format=mp4&quality=5";
  assert.equal(isPlayable(url),true);
  assert.equal(isPlayable(url.replace("gapfilm.ir","notgapfilm.ir")),false);
  assert.equal(isPlayable(url.replace("mp4","zip")),false);
  assert.equal(isPlayable("https://example.org/video.mkv?key=1"),true);
  assert.equal(new URL(watchUrl(url,"test",1),"https://example.org").searchParams.get("u"),url);
});
