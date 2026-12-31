// Confirm the public site serves the paired index, media shards and changed covers.
import fs from "node:fs";
import {createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";

const origin="https://app.khouzkhabar.cv/";
const text=file=>fs.readFileSync("site/"+file,"utf8").replaceAll("\r\n","\n");
const catalog=text("data-index.js");
const rows=JSON.parse(catalog.match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
const manifest=JSON.parse(fs.readFileSync("poster_covers.json","utf8"));
const queue=[];
const shards=new Set();
for (const row of rows) {
  const entry=manifest[row[12]];
  if (!entry || row[7]!==`${origin}covers/${entry[1]}.webp`) continue;
  if (entry[2]) queue.push(`covers/${entry[1]}.webp`);
  shards.add(row[6]);
}
const allShards=[...new Set(rows.map(row=>row[6]))];
const files=process.argv.includes("--all-shards")?allShards:[...shards].filter((_,i)=>i%20===0);
queue.push(...files.map(n=>`shards-${n}.js`));
async function verify(file) {
  for (let attempt=0; attempt<4; attempt++) {
    try {
      const response=await fetch(origin+file+`?verify=${Date.now()}`,{
        redirect:"error",signal:AbortSignal.timeout(25000)
      });
      if (!response.ok) throw Error(`${file}: HTTP ${response.status}`);
      if (file.endsWith(".webp")) {
        const hash=createHash("sha256").update(new Uint8Array(await response.arrayBuffer())).digest("hex");
        assert.equal(file,`covers/${hash.slice(0,24)}.webp`);
      } else {
        assert.ok((await response.text()).replaceAll("\r\n","\n")===text(file),file);
      }
      return;
    } catch (e) {
      if (attempt===3) throw e;
      await delay(4500*(attempt+1));
    }
  }
}
await verify("data-index.js");
const covers=queue.length-files.length;
await Promise.all(Array.from({length:4},async()=>{
  while(queue.length) await verify(queue.shift());
}));
console.log({liveTitles:rows.length,verifiedCovers:covers,verifiedShards:files.length});
