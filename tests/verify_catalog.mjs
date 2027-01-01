// Compare published links to a known revision: node tests/verify_catalog.mjs HEAD
import fs from "node:fs";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {matches} from "../reel_restore.mjs";

const rev = process.argv[2] || "HEAD";
const git = (args, options={}) => execFileSync("git",args,{maxBuffer:200e6,...options});
const files = git(["ls-tree","-r","--name-only",rev,"site"]).toString().trim()
  .split(/\r?\n/).filter(f=>/^site\/shards-\d+\.js$/.test(f));
assert.ok(files.length);
const data = git(["cat-file","--batch"],{input:files.map(f=>`${rev}:${f}\n`).join("")});
function shard(text, urls) {
  const j = JSON.parse(text.slice(text.indexOf(",")+1,text.lastIndexOf(");")));
  for (const r of j.recs) {
    for (const link of [...r.d||[],...r.dub||[],r.alt]) if (link) urls.add(link[0]);
    for (const [,eps] of r.s||[]) for (const [,links] of eps) for (const [url] of links) urls.add(url);
  }
  return j;
}
const old = new Set(), current = new Set();
let offset=0;
for (const file of files) {
  const end = data.indexOf(10,offset);
  const size = Number(data.toString("utf8",offset,end).split(" ").pop());
  shard(data.toString("utf8",end+1,end+1+size),old);
  offset=end+size+2;
}
const index = JSON.parse(fs.readFileSync("site/data-index.js","utf8").match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
const archive = new Set(JSON.parse(fs.readFileSync("archive_ids.json","utf8")));
const covers = fs.existsSync("poster_covers.json") ? JSON.parse(fs.readFileSync("poster_covers.json","utf8")) : {};
const streamwide = JSON.parse(fs.readFileSync("streamwide_links.json","utf8"));
const pages = JSON.parse(fs.readFileSync("reel_restored.json","utf8"));
const restored = new Map(matches.filter(([path])=>pages[path]).map(([path,,id])=>[id,pages[path]]));
const accounted = new Set(index.map(r=>r[12]));
for (const [path,,id,...aliases] of matches) {
  if (!pages[path]?.downloads.length) continue;
  assert.ok(accounted.has(id),path);
  for (const alias of aliases) accounted.add(alias);
}
for (const id of archive) assert.ok(accounted.has(id),id);
assert.equal(new Set(index.map(r=>r[12])).size,index.length);
let count=0;
for (const n of new Set(index.map(r=>r[6]))) {
  const {start,recs}=shard(fs.readFileSync(`site/shards-${n}.js`,"utf8"),current);
  assert.equal(start,count);
  for (const rec of recs) {
    const r=index[count++];
    assert.equal(r[6],n);
    assert.ok(r[7],r[0]);
    const cover = covers[r[12]];
    if (r[7].startsWith("https://app.khouzkhabar.cv/covers/")) {
      assert.match(cover?.[1] || "",/^[a-f0-9]{24}$/,r[0]);
      assert.equal(r[7],`https://app.khouzkhabar.cv/covers/${cover[1]}.webp`);
      assert.ok(fs.statSync(`site/covers/${cover[1]}.webp`).size>0);
    }
    const extra = streamwide[r[12]];
    if (extra) {
      assert.equal(r[1],extra.year);
      const links = new Map([...(rec.d||[]),...(rec.dub||[])].map(l=>[l[0],l[1]]));
      for (const [u,q,checked] of extra.files) {
        assert.equal(new URL(u).origin,"https://storage.antstg.com");
        assert.ok(links.has(u),r[0]);
        assert.ok(links.get(u).startsWith(q),r[0]);
        assert.equal(links.get(u).includes("ابتدای فایل ویدیویی خوانده شد"),checked===1);
        assert.equal(links.get(u).includes("دریافت فایل تأیید نشد"),!checked);
      }
      delete streamwide[r[12]];
    }
    const page = restored.get(r[12]);
    if (page) {
      assert.equal(r[7].startsWith("https://app.khouzkhabar.cv/covers/") ? cover[0] : r[7],page.image);
      assert.equal(rec.ov,page.summary);
      const urls=new Set([...(rec.d||[]),...(rec.dub||[]),rec.alt,
        ...(rec.s||[]).flatMap(([,eps])=>eps.flatMap(([,ls])=>ls))]
        .filter(Boolean).map(l=>l[0].split("?v=")[0]));
      for (const link of page.downloads) assert.ok(urls.has(link.url.split("?v=")[0]),link.url);
    }
    if (r[5]) assert.ok(rec.s?.length || rec.d?.length,r[0]);
    else {
      assert.ok(archive.has(r[12]),r[0]);
      assert.deepEqual(rec.d,[]);
    }
  }
}
assert.equal(count,index.length);
assert.deepEqual(Object.keys(streamwide),[]);
const lost=[...old].filter(u=>!current.has(u));
const swaps=JSON.parse(fs.readFileSync("reel_replacements.json","utf8"));
const approved=new Map(swaps.map(x=>[x.old,x]));
const unexpected=lost.filter(u=>{
  const x=approved.get(u);
  return !x||!current.has(x.url)||!(x.bytes>1000000)||!Number.isFinite(Date.parse(x.checked))||
    !/^https:\/\/[\w-]+\.abrtech\.top\//.test(x.url)||/film2media|abrtech\.top/i.test(u);
});
console.log({titles:count,previousURLs:old.size,currentURLs:current.size,replaced:lost.length-unexpected.length,lost:unexpected.length});
assert.deepEqual(unexpected.slice(0,5),[]);
