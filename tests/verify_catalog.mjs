// Compare published links to a known revision: node tests/verify_catalog.mjs HEAD
import fs from "node:fs";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";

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
assert.equal(new Set(index.map(r=>r[12])).size,index.length);
let count=0;
for (const n of new Set(index.map(r=>r[6]))) {
  const {start,recs}=shard(fs.readFileSync(`site/shards-${n}.js`,"utf8"),current);
  assert.equal(start,count);
  for (const rec of recs) {
    const r=index[count++];
    assert.equal(r[6],n);
    assert.ok(r[5] && r[7],r[0]);
    assert.ok(rec.s?.length || rec.d?.length,r[0]);
  }
}
assert.equal(count,index.length);
const lost=[...old].filter(u=>!current.has(u));
console.log({titles:count,previousURLs:old.size,currentURLs:current.size,lost:lost.length});
assert.deepEqual(lost.slice(0,5),[]);
