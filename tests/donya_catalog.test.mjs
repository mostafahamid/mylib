import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {attachFiles,nameKey,parseFile} from "../donya_catalog.mjs";

const series={type:"series",title:"Example Show",imdb:"tt1234567",year:2020};
const base="https://dls.example.org/DonyayeSerial/series4/tt1234567/SoftSub/S02/720p.Web-DL/";
const url=base+"Example.Show.S02E03.720p.SoftSub.mkv";

test("numbered movie title must match in full and cannot include a split file suffix",()=>{
  const entry={type:"movie",title:"Example Part 2: Return",year:2026,imdb:"tt1234567"};
  const file="https://dls.example.org/DonyayeSerial/movie4/2026/tt1234567/SoftSub/Example.Part.2.Return.2026.720p.mkv";
  assert.ok(parseFile(file,entry));
  assert.equal(parseFile(file.replace(".Return",""),entry),null);
  assert.equal(parseFile(file.replace(".mkv",".Part.1.mkv"),entry),null);
});

test("direct episodes require matching show, season, quality and a single episode",()=>{
  assert.equal(parseFile(url,series).episode,3);
  assert.equal(parseFile(url.replace(".720p.SoftSub",""),series).quality,"720p");
  const named=url.replace("tt1234567","Example.Show");
  assert.equal(parseFile(named,series).season,2);
  for(const invalid of [base,base.slice(0,-1),url+"?token=1",url.replace("tt1234567","tt1234568"),
    named.replace("Example.Show","Other.Show"),named.replace("Show.S02","Other.S02"),
    url.replace("S02E","S03E"),url.replace("E03","E03E04"),url.replace("E03","E03-E04"),
    url.replace(".mkv",".trailer.mp4"),url.replace(".mkv",".zip")]){
    assert.equal(parseFile(invalid,series),null,invalid);
  }
});

test("adding numbered seasons preserves the unnumbered links, dub and backup",()=>{
  const main={u:"main",q:"1080p"},dub={u:"dub",q:"720p"},alt={u:"alt",q:"480p"};
  const row={...series,id:"tv:42",y:2020,links:[main,dub,alt],cur:{episodic:false,main:[main],dub:[dub],alt}};
  const input={...series,target:row.id,files:[url],checked:[]};
  assert.equal(attachFiles([row],[input]).files,1);
  assert.equal(attachFiles([row],[input]).files,0);
  const [numbered,loose]=row.cur.seasons;
  assert.equal(numbered[0],2);
  assert.equal(numbered[1][0][0],3);
  assert.equal(loose[0],0);
  assert.deepEqual(loose[1][0][1].map(l=>l[0]),["main","dub","alt"]);
  assert.equal(loose[1][0][1][1][3],1);
});

test("archive-only series keep their type without inventing a playable season",()=>{
  const rows=[];
  const item={...series,poster:"https://donyayeserial-new1.top/wp-content/uploads/2026/10/tt1234567.webp",files:[]};
  attachFiles(rows,[item]);
  assert.equal(rows.length,0);
  attachFiles(rows,[{...item,archiveOnly:true},{...item,archiveOnly:true}]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].type,"series");
  assert.equal(rows[0].cur.episodic,false);
  assert.deepEqual(rows[0].links,[]);
});

test("the built catalog contains every selected source file on its intended title and episode",()=>{
  const text=name=>fs.readFileSync(new URL("../"+name,import.meta.url),"utf8");
  const source=new Set();
  for(const line of text("donya-scan/pages.ndjson").split("\n")){
    if(!line)continue;
    const p=JSON.parse(line);
    if(p.status===200)for(const u of p.files||[])source.add(u);
  }
  const rows=JSON.parse(text("site/data-index.js").match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
  const entries=JSON.parse(text("donya_links.json"));
  const supplement=JSON.parse(text("donya_supplement.json"));
  const restored=new Map(JSON.parse(text("reel_updates.json")).map(x=>[x.target,x.downloads]));
  const archive=new Set(JSON.parse(text("archive_ids.json")));
  const pages=new Set(JSON.parse(text("donya-scan/maps.json")).map(x=>x.page));
  for(const entry of supplement){
    assert.ok(pages.has(entry.page));
    assert.equal(!!entry.archiveOnly,!entry.files.length);
    if(entry.archiveOnly)assert.ok(archive.has("imdb:"+entry.imdb));
  }
  entries.push(...supplement);
  const targets=new Map(entries.map(x=>[x.target||"imdb:"+x.imdb,x]));
  assert.equal(targets.size,entries.length);
  assert.equal(new Set(entries.map(x=>x.imdb)).size,entries.length);
  const added=entries.filter(x=>!x.target);
  assert.equal(new Set(added.map(x=>[x.type,nameKey(x.title),x.year].join(":"))).size,added.length);
  const seen=new Set();
  for(const n of new Set(rows.map(r=>r[6]))){
    const raw=text(`site/shards-${n}.js`);
    const {start,recs}=JSON.parse(raw.slice(raw.indexOf("{"),raw.lastIndexOf("}")+1));
    recs.forEach((rec,i)=>{
      const id=rows[start+i][12],entry=targets.get(id);
      if(!entry)return;
      targets.delete(id);
      if(entry.archiveOnly&&restored.has(id)){
        assert.equal(rows[start+i][5],restored.get(id).length);
        assert.equal(rows[start+i][2],entry.type==="series"?1:0);
      }else if(entry.archiveOnly){
        assert.equal(rows[start+i][5],0);
        assert.equal(rows[start+i][2],entry.type==="series"?1:0);
        assert.deepEqual(rec.d,[]);
        assert.ok(!rec.s);
      }
      const links=new Map();
      for(const l of [...rec.d||[],...rec.dub||[],rec.alt])if(l)links.set(l[0],[0,0,l]);
      for(const [s,eps] of rec.s||[])for(const [e,ls] of eps)for(const l of ls)links.set(l[0],[s,e,l]);
      for(const u of entry.files){
        assert.ok(source.has(u)&&!seen.has(u),u);
        seen.add(u);
        const file=parseFile(u,entry);
        assert.ok(file&&links.has(u),u);
        const [season,episode,l]=links.get(u);
        assert.equal(season,file.season);
        assert.equal(episode,file.episode);
        assert.ok(l[1].startsWith(file.quality));
        if(!entry.checked.includes(u)){
          assert.match(l[1],/دریافت فایل تأیید نشد/);
          assert.equal(l[4],"download");
        }
      }
    });
  }
  assert.equal(targets.size,0,[...targets.keys()].slice(0,5).join(", "));
});
