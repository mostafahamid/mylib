import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const ctx = {window:{},setTimeout,clearTimeout};
vm.runInNewContext(fs.readFileSync("site/lib.js","utf8"),ctx);
const {LIB} = ctx.window;
const row = (path,id="local:42") => {
  const r = ["A & B <movie>",2020,0];
  r[7] = path;
  r[12] = id;
  return r;
};

test("TMDB, migrated uploads and hosted covers use distinct alternatives", () => {
  const r = row("/test.jpg");
  assert.deepEqual([...LIB.posterSources(r)], [LIB.posterUrl(r[7]),LIB.posterDirect(r[7])]);
  const old = row("https://www.myf2m.local/wp-content/uploads/2025/03/one.jpg");
  assert.deepEqual([...LIB.posterSources(old)],["https://www.f2mland.top/wp-content/uploads/2025/03/one.jpg"]);
  const hosted = row("https://app.khouzkhabar.cv/covers/test.webp","imdb:tt0079470");
  assert.deepEqual([...LIB.posterSources(hosted)], [hosted[7],"https://images.metahub.space/poster/small/tt0079470/img"]);
});

test("a failed backdrop falls back to the title's own poster", () => {
  const r = row("https://app.khouzkhabar.cv/covers/test.webp");
  const img = LIB.loadPoster({},r,"/scene.jpg",1280);
  assert.equal(img.src,LIB.posterUrl("/scene.jpg",1280));
  img.onerror();
  assert.equal(img.src,LIB.posterDirect("/scene.jpg",1280));
  img.onerror();
  assert.equal(img.src,r[7]);
  img.naturalWidth=300;
  img.naturalHeight=450;
  img.onload();
  assert.equal(img.onerror,null);
});

test("invalid images terminate in escaped, identifiable offline art", () => {
  const img = LIB.loadPoster({dataset:{},naturalWidth:1,naturalHeight:1},row("/one.jpg"));
  img.onload();
  img.onerror();
  assert.equal(img.onerror,null);
  assert.equal(img.dataset.titleArt,"true");
  assert.match(decodeURIComponent(img.src),/A &amp; B &lt;movie&gt;/);
  assert.equal(LIB.loadPoster({dataset:{}},row("")).dataset.titleArt,"true");
});
