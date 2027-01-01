import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {updateZard} from "../source_updates.mjs";
import {parseFile} from "../donya_catalog.mjs";
const text=n=>fs.readFileSync(new URL("../"+n,import.meta.url),"utf8");
const plan=JSON.parse(text("donya_alternatives.json"));
const reel=JSON.parse(text("reel_updates.json"));
test("a protected source is never swapped; failed probes retain the old link",()=>{
  const x=plan.find(x=>x.type==="movie"&&x.key.endsWith(":soft"));
  const f=parseFile(x.url,x);
  const page={downloads:[{url:x.old}]};
  const ser=l=>[l.u,l.q,l.sub];
  for(const [ok,protectedLink] of [[true,true],[false,false],[true,false]]){
    const main=[{u:x.old,q:f.quality,sub:f.sub}];
    const row={id:x.id,y:x.year,cur:{main,dub:[]},links:[...main]};
    updateZard([row],[{...x,ok,bytes:5000000,checked:"2027-01-01"}],[page],protectedLink?[page]:[],ser);
    assert.equal(main[0].u,ok&&!protectedLink?x.url:x.old);
    assert.equal(main.length,ok?1:2);
    if(!ok)assert.equal(main[1].downloadOnly,true);
  }
});
test("source updates are on the right cards and episodes with verification labels",()=>{
  const pages=new Map();
  for(const line of text("donya-scan/pages.ndjson").split("\n")){
    if(!line)continue;
    const p=JSON.parse(line);
    if(p.status===200)pages.set(p.page,p.files);
  }
  const expected=new Map();
  for(const x of plan){
    assert.ok(pages.get(x.page).includes(x.url));
    const f=parseFile(x.url,x);
    assert.equal(f.key,x.key);
    expected.set(x.url,[x.id,f.season,f.episode,!!x.ok]);
    if(!x.ok)expected.set(x.old,[x.id,f.season,f.episode]);
  }
  for(const x of reel)for(const d of x.downloads){
    assert.ok(!expected.has(d.url));
    expected.set(d.url,[x.target||"imdb:"+x.imdb,d.season||0,d.episode||0,d.checked]);
  }
  const rows=JSON.parse(text("site/data-index.js").match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
  for(const n of new Set(rows.map(r=>r[6]))){
    const raw=text(`site/shards-${n}.js`);
    const {start,recs}=JSON.parse(raw.slice(raw.indexOf("{"),raw.lastIndexOf("}")+1));
    recs.forEach((rec,i)=>{
      function check(l,s=0,e=0){
        const value=expected.get(l?.[0]);
        if(!value)return;
        assert.deepEqual(value.slice(0,3),[rows[start+i][12],s,e]);
        if(value[3]===false){
          assert.match(l[1],/دریافت فایل تأیید نشد/);
          assert.equal(l[4],"download");
        }
        expected.delete(l[0]);
      }
      for(const l of [...rec.d||[],...rec.dub||[],rec.alt])check(l);
      for(const [s,eps] of rec.s||[])for(const [e,ls] of eps)for(const l of ls)check(l,s,e);
    });
  }
  assert.equal(expected.size,0,[...expected.keys()].slice(0,3).join("\n"));
});
