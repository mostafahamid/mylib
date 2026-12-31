// A trailer-only publication must not lose or replace any existing media.
import fs from "node:fs";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";

const revision = process.argv[2] || "HEAD";
const git = args => execFileSync("git",args,{encoding:"utf8",maxBuffer:30e6});
const read = path => fs.readFileSync(path,"utf8");
const previous = path => git(["show",`${revision}:${path}`]);
const rows = text => JSON.parse(text.match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
const before = rows(previous("site/data-index.js"));
const after = rows(read("site/data-index.js"));
assert.equal(after.length,before.length);
for (const [i,row] of after.entries()) {
  assert.equal(row[12],before[i][12]);
  assert.equal(row[7],before[i][7],row[0]);
}
const shard = text => JSON.parse(text.slice(text.indexOf("{"),text.lastIndexOf("}")+1));
const changed = new Set(git(["diff","--name-only",revision,"--","site/shards-*.js"]).trim().split("\n"));
let added=0, total=0;
for (const n of new Set(after.map(r=>r[6]))) {
  const file=`site/shards-${n}.js`;
  const next=shard(read(file));
  const old=changed.has(file)?shard(previous(file)):next;
  assert.equal(old.start,next.start);
  assert.equal(old.recs.length,next.recs.length);
  for (const [i,record] of next.recs.entries()) {
    const prior=old.recs[i];
    const id=after[i+next.start][12];
    for (const key of ["preview","trailer"]) {
      if (prior[key]) assert.equal(record[key],prior[key],`${id}: ${key}`);
    }
    if (record.preview || record.trailer) {
      total++;
      if (!prior.preview && !prior.trailer) added++;
    }
  }
}
console.log({total,added});
