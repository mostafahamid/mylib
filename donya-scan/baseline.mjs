import {execFileSync} from "node:child_process";
import {file,read} from "./web.mjs";
import {nameKey,titleKey} from "../donya_catalog.mjs";
const root="../";
const rev=process.env.DONYA_BASE||"ae52972";
const git=(args,input)=>execFileSync("git",args,{cwd:file(root),input,maxBuffer:220e6});
const raw=git(["show",rev+":site/data-index.js"]).toString();
export const rows=JSON.parse(raw.match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
const names=Array.from(new Set(rows.map(r=>r[6])),n=>`${rev}:site/shards-${n}.js\n`);
const blobs=git(["cat-file","--batch"],names.join(""));
export const byId=new Map(), records=new Map(),urlId=new Map();
const add=(m,key,id)=>{
  if(!key)return;
  if(!m.has(key))m.set(key,new Set());
  m.get(key).add(id);
};
export const imdb=new Map(),identity=new Map(),english=new Map(),aliases=new Map(),persian=new Map();
const loose=s=>s.replace(/^(?:the|an|a)(?=.{5})/,"").replace(/and/g,"");
const keyUrl=s=>s?.replace(/&#0*38;|&amp;/g,"&").replace(/\?v=\d+$/,"");
export const faKey=s=>String(s||"").normalize("NFKD").replace(/\p{M}/gu,"").replace(/[يى]/g,"ی").replace(/ك/g,"ک")
  .replace(/[أإآ]/g,"ا").replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)&15)).replace(/[^آ-ی0-9]/g,"");
export const series=r=>r[12].startsWith("tv:")||r[2]===1||(r[2]===2&&r[14]>0);
const PERSIAN=/[\u0600-\u06FF]/;
export function displayKeys(text,year){
  const keys=new Set(),tk=titleKey(text,year);
  if(tk)keys.add(tk);
  const tokens=String(text||"").split(/\s+/).filter(Boolean),runs=[];
  let run=[];
  for(const t of tokens){
    if(PERSIAN.test(t)||/^[()[\]،,|/–—-]+$/.test(t)){if(run.length){runs.push(run);run=[]}continue}
    run.push(t);
  }
  if(run.length)runs.push(run);
  for(const rr of runs){
    const variants=[rr];
    const firstLatin=rr.findIndex(t=>/[A-Za-z]/.test(t));
    if(firstLatin>0&&rr.slice(0,firstLatin).every(t=>/^\d+$/.test(t)))variants.push(rr.slice(firstLatin));
    for(const v of variants){
      const clean=v.filter(t=>t!==String(year||"")).join(" ");
      const key=nameKey(clean);
      if(key&&(v.some(t=>/[A-Za-z]/.test(t))||/^\d+$/.test(clean.trim())))keys.add(key);
    }
  }
  return keys;
}
function strong(key,id){
  if(!key)return;
  add(english,key,id);add(aliases,key,id);add(aliases,loose(key),id);
}
function setId(tt,id){
  if(!/^tt\d{7,10}$/.test(tt))return;
  add(imdb,tt,id);
  if(id)add(identity,id,tt);
}
let pos=0;
for(const name of names){
  const end=blobs.indexOf(10,pos),size=Number(blobs.toString("utf8",pos,end).split(" ").at(-1));
  const s=blobs.toString("utf8",end+1,end+size+1);
  pos=end+size+2;
  const {start,recs}=JSON.parse(s.slice(s.indexOf("{"),s.lastIndexOf("}")+1));
  for(const [i,record] of recs.entries()){
    const r=rows[start+i],id=r[12];
    byId.set(id,r);records.set(id,record);
    for(const k of [...displayKeys(r[0],r[1]),nameKey(r[15]),nameKey(record.on),nameKey(record.n)])strong(k,id);
    add(persian,faKey(r[16]),id);
    setId(r[7]?.match(/tt\d{7,10}/)?.[0],id);
    for(const l of [...record.d||[],...record.dub||[],record.alt,...(record.s||[]).flatMap(([,a])=>a.flatMap(([,ls])=>ls))]){
      if(!l?.[0])continue;
      const u=keyUrl(l[0]);
      if(!urlId.has(u))urlId.set(u,id);
      else if(urlId.get(u)!==id)urlId.set(u,null);
      let filename=u.split(/[?#]/)[0].split("/").pop();
      try{filename=decodeURIComponent(filename)}catch{continue}
      const match=/^(.+?)[._ -](?:19\d\d|20[012]\d|s\d{1,2}e\d{1,3})(?:[._ -]|$)/i.exec(filename);
      if(match&&nameKey(match[1]).length>3)add(aliases,loose(nameKey(match[1])),id);
    }
  }
}
for(const [k,item] of Object.entries(read(root+"tmdb_cache.json").items)){
  const id=item?.m+":"+item?.id;
  if(!byId.has(id))continue;
  for(const v of [item.on,item.n]){
    const nk=nameKey(v);
    strong(nk,id);
    if(v&&/[آ-ی]/.test(v))add(persian,faKey(v),id);
  }
}
for(const source of ["f2mland_links","f2mreel_links","reel_restored","zardfilm_links","documentary_links","local_links"]){
  for(const x of Object.values(read(root+source+".json"))){
    const tt=/^tt\d{7,10}$/.test(x.imdb)?x.imdb:x.image?.match(/tt\d{7,10}/)?.[0];
    const matched=new Set((x.downloads||[]).map(d=>urlId.get(keyUrl(typeof d==="string"?d:d.url))).filter(Boolean));
    if(tt&&!matched.size)setId(tt,null);
    for(const id of matched){
      if(tt)setId(tt,id);
      const tk=titleKey(x.title,x.year||byId.get(id)[1]);
      if(tk&&/[A-Za-z]/.test(x.title||""))strong(tk,id);
      add(persian,faKey(x.title_fa),id);
    }
  }
}
function within(ids,year,tv){
  return [...(ids||[])].map(validRow).some(r=>r&&series(r)===tv&&(!r[1]||Math.abs(r[1]-year)<=1));
}
function linkEvidence(id,key,tt){
  const rec=records.get(id);
  if(!rec||key.length<5)return false;
  const links=[...(rec.d||[]),...(rec.dub||[]),...(rec.alt?[rec.alt]:[]),...(rec.s||[]).flatMap(([,a])=>a.flatMap(([,ls])=>ls))];
  return links.some(l=>{
    const u=String(l?.[0]||"");
    if(tt&&u.includes(tt))return true;
    const base=u.split(/[?#]/)[0];
    const file=base.split("/").pop()||"";
    return [base,file].some(part=>{
      let s=part;try{s=decodeURIComponent(part)}catch{}
      return nameKey(s).includes(key);
    });
  });
}
function validRow(id){const r=id&&byId.get(id);return r&&r[2]!==4&&!/کالکشن/.test(r[0])?r:null}
const uniqueRows=arr=>[...new Map(arr.map(r=>[r[12],r])).values()];
function candidate(item){
  const {title,year,imdb:tt,type,fa}=item,key=nameKey(title),tv=type==="series",faK=faKey(fa);
  const typeOk=r=>series(r)===tv;
  const metaTitle=(r,k)=>nameKey(r[15])===k||nameKey(records.get(r[12])?.on)===k;
  const strongRows=uniqueRows([...(english.get(key)||[])].map(validRow).filter(r=>r&&typeOk(r)));
  const same=strongRows.filter(r=>r[1]===year);
  if(same.length===1)return {target:same[0][12],via:"title/year"};
  if(same.length>1)return {why:"possible duplicate",detail:same.map(r=>r[12])};
  const unknown=strongRows.filter(r=>!r[1]);
  if(unknown.length===1)return {target:unknown[0][12],via:"title/year unknown"};
  if(unknown.length>1)return {why:"possible duplicate",detail:unknown.map(r=>r[12])};
  const metaNear=strongRows.filter(r=>r[1]&&Math.abs(r[1]-year)<=1&&(metaTitle(r,key)||linkEvidence(r[12],key,tt)));
  if(metaNear.length===1)return {target:metaNear[0][12],via:"English title/year±1"};
  if(metaNear.length>1)return {why:"possible duplicate",detail:metaNear.map(r=>r[12])};
  const ttRows=uniqueRows([...(imdb.get(tt)||[])].map(validRow).filter(r=>r&&typeOk(r)));
  const ttCompat=ttRows.filter(r=>!r[1]||Math.abs(r[1]-year)<=1||
    (tv&&identity.get(r[12])?.size===1&&metaTitle(r,key)));
  if(ttCompat.length===1)return {target:ttCompat[0][12],via:"IMDb"};
  if(ttCompat.length>1){
    const inStrong=ttCompat.filter(r=>strongRows.includes(r));
    if(inStrong.length===1)return {target:inStrong[0][12],via:"IMDb+title"};
    return {why:"conflicting ID",detail:ttCompat.map(r=>r[12])};
  }
  if(faK.length>=4){
    const pf=uniqueRows([...(persian.get(faK)||[])].map(validRow).filter(r=>r&&typeOk(r)&&r[1]===year));
    if(pf.length===1)return {target:pf[0][12],via:"Persian title/year"};
    if(pf.length>1)return {why:"possible duplicate",detail:pf.map(r=>r[12])};
  }
  if(ttRows.length||within(english.get(key),year,tv))return {why:"possible duplicate"};
  if(!/[a-z]/.test(key))return {why:"short name"};
  if(key.length<3&&!(/^tt\d{7,10}$/.test(tt||"")&&ttRows.length===0))return {why:"short name"};
  return {via:"new"};
}

// Different films despite a shared translated name or a release one year apart.
const distinct=new Map([
  ["tt6083230","movie:451918"], // Little Forest / Little Woods
  ["tt26451068","movie:1078744"], // Escape (island) / Escape (prison)
  ["tt7692822","movie:1287598"], // Driven (taxi) / Driven (DeLorean)
  ["tt10530286","movie:952041"], // The Beast (Korea) / The Beast (2020)
  ["tt12361178","movie:1029827"], // Malayalam / Hindi Drishyam 2
  ["tt0851577","movie:1635"], // Ostrov / The Island
  ["tt6101820","movie:381341"], // Spanish / Italian Perfect Strangers
  ["tt10674930","movie:431580"], // Abominable (horror) / animation
  ["tt8075016","movie:522241"], // The Courier (2019) / (2020)
  ["tt15198608","movie:766507"], // Prey (2021) / (2022)
  ["tt11105376","movie:545237"], // The Nest (2021) / (2020)
  ["tt10471904","local:af4a35306afdfb13b745"], // Oscars 2022 / 2023
]);
// Source and display title disagree on these cards; metadata alone is unsafe.
const disputed=new Set([
  "movie:10145","movie:146216","movie:17474","movie:363992","movie:41505",
  "movie:810","movie:834404","movie:83533","movie:9282","movie:89455",
  "movie:755898","movie:10982","movie:34813","movie:615658","movie:348",
  "movie:439","movie:39514","movie:10567","movie:431017","movie:25935"
]);
export function match(item){
  const result=candidate(item),id=result.target;
  if(result.via==="new"){
    const collections=[...(english.get(nameKey(item.title))||[])].filter(k=>{
      const row=byId.get(k);
      return row&&row[2]!==4&&/کالکشن/.test(row[0])&&row[1]===item.year;
    });
    if(collections.length)return {why:"collection",detail:collections};
  }
  if(!id)return result;
  const r=byId.get(id),key=nameKey(item.title),ids=identity.get(id);
  const reject=why=>({why,detail:[id]});
  if(item.type==="movie"&&records.get(id)?.s?.length)return reject("episodic record");
  if(distinct.get(item.imdb)===id&&!imdb.get(item.imdb)?.has(id))return {via:"new"};
  // Preserve the published Run & Gun edition on its matching TMDB record.
  if(item.imdb==="tt14039086"&&id==="movie:910596")return result;
  if(ids?.size&&!ids.has(item.imdb))return reject("conflicting ID");
  if(disputed.has(id))return reject("conflicting display title");
  const original=nameKey(r[15]);
  const exact=original===key||titleKey(r[0],r[1])===key;
  if(ids?.size>1&&!exact&&!linkEvidence(id,key,item.imdb))return reject("mixed identities");
  if(result.via==="title/year unknown"&&!exact&&!ids?.has(item.imdb))return reject("partial title");
  if(result.via==="Persian title/year"&&original&&/[a-z]/.test(original)&&
      !linkEvidence(id,key,item.imdb)&&!ids?.has(item.imdb)&&
      !["movie:170522","movie:388192","movie:585083","movie:697843","movie:980477"].includes(id)){
    return reject("translation only");
  }
  return result;
}
