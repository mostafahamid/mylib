// node scan_public_trailers.mjs uptv|filmr [directory containing the publisher's queues] [--refresh]
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {catalogTitle,inspectMp4,matchesSource,pageTitle,trailerMetadata,trailerRedirect,validSourceClip} from "./trailer_sources.mjs";

const source=process.argv[2];
if(!["uptv","filmr"].includes(source))throw Error("Choose uptv or filmr");
const root=path.dirname(fileURLToPath(import.meta.url));
const out=path.resolve(process.argv[3]&&!process.argv[3].startsWith("--")?process.argv[3]:path.join(root,".."));
const home=source==="uptv"?"https://www.uptvs.com/":"https://filmr.ir/";
const maps=source==="uptv"?"sitemap.xml":"sitemap_index.xml";
const cache=path.join(out,`${source}-trailer-pages.json`);
const journal=path.join(out,`${source}-trailer-scan.ndjson`);
const output=path.join(out,"direct-trailers.ndjson");
const read=f=>fs.readFileSync(f,"utf8");
const lines=f=>fs.existsSync(f)?read(f).split("\n").slice(0,-1).filter(Boolean).map(l=>JSON.parse(l)):[];
const slot=new Map();
let stopped=false;

async function request(url,headers={}){
  const host=new URL(url).hostname;
  const when=Math.max(slot.get(host)||0,Date.now());
  slot.set(host,when+900);
  if(when>Date.now())await delay(when-Date.now());
  if(stopped)throw Error("stopped");
  const r=await fetch(url,{headers,redirect:"manual",signal:AbortSignal.timeout(19000)});
  if([403,429].includes(r.status)||r.headers.has("retry-after")){
    stopped=true;
    console.log("Paused",host,r.status,r.headers.get("retry-after"));
    await r.body?.cancel();
    throw Error("Source paused");
  }
  if(r.status>=500){await r.body?.cancel();throw Error("HTTP "+r.status)}
  return r;
}
async function text(url){
  const r=await request(url);
  if(r.status!==200){await r.body?.cancel();return null}
  return r.text();
}
async function pages(){
  if(fs.existsSync(cache)&&!process.argv.includes("--refresh"))return JSON.parse(read(cache));
  const loc=s=>Array.from((s||"").matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g),m=>m[1]);
  const files=loc(await text(home+maps)).filter(u=>u.startsWith(home)&&/^post-sitemap[-0-9]*\.xml$/.test(u.slice(home.length)));
  if(!files.length)throw Error("No sitemaps returned");
  const result=new Set();
  for(const file of files.reverse()){
    const xml=await text(file);
    if(!xml)throw Error("Incomplete sitemap");
    for(const url of loc(xml))if(url.startsWith(home)&&pageTitle(source,url))result.add(url);
  }
  if(!result.size)throw Error("Empty sitemap");
  fs.writeFileSync(cache,JSON.stringify([...result]));
  return [...result];
}
async function probe(src){
  return inspectMp4(async (first,last)=>{
    const headers={Range:`bytes=${first}-${last}`};
    let response=await request(src,headers);
    if([301,302,307,308].includes(response.status)){
      const location=trailerRedirect(source,src,response.headers.get("location"));
      await response.body?.cancel();
      if(!location)return null;
      response=await request(location,headers);
    }
    const range=new RegExp(`^bytes ${first}-${last}/(\\d+)$`).exec(response.headers.get("content-range"));
    if(!range||response.status!==206||!/^video\/mp4\b/i.test(response.headers.get("content-type"))||
       Number(response.headers.get("content-length"))!==last-first+1){
      await response.body?.cancel();
      return null;
    }
    const buf=Buffer.from(await response.arrayBuffer());
    return buf.length===last-first+1?{buf,size:+range[1]}:null;
  });
}
const rows=JSON.parse(read(path.join(root,"site/data-index.js")).match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
const skip=new Set(),used=new Set();
for(const n of new Set(rows.map(r=>r[6]))){
  const raw=read(path.join(root,`site/shards-${n}.js`));
  const {start,recs}=JSON.parse(raw.slice(raw.indexOf("{"),raw.lastIndexOf("}")+1));
  recs.forEach((v,i)=>{
    if(v.preview||v.trailer)skip.add(rows[start+i][12]);
    if(v.trailer)used.add(v.trailer);
  });
}
for(const file of [output,path.join(out,"trailer-results.ndjson")]){
  for(const [id,url] of lines(file))if(url){skip.add(id);used.add(url)}
}
const variants=process.argv.includes("--review-variants");
const last=new Map(lines(journal).map(([,page,status])=>[page,status]));
const titles=new Map(),dated=new Map();
const insert=(map,k,v)=>map.set(k,map.has(k)&&map.get(k)!==v?null:v);
for(const r of rows){
  const name=catalogTitle(r);
  if(!name)continue;
  insert(titles,name,r);
  insert(dated,`${name}:${r[1]}`,r);
}
const refs=new Map();
for(const file of ["f2mreel_links.json","f2mland_links.json"]){
  for(const v of JSON.parse(read(path.join(root,file)))){
    if(!/^tt\d{7,10}$/.test(v.imdb))continue;
    const match=v.title?.match(/\b((?:19|20)\d{2})\s*$/);
    if(!match)continue;
    const title=v.title.slice(0,match.index).normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/&/g,"and").replace(/[^a-z0-9]/g,"");
    insert(refs,`${title}:${match[1]}`,v.imdb);
  }
}
const jobs=[];
for(const page of new Set(await pages())){
  if(!page.startsWith(home))continue;
  if(variants?last.get(page)!=="mismatch":last.has(page)&&last.get(page)!=="error")continue;
  const info=pageTitle(source,page);
  if(!info||(!info.year&&source==="filmr"))continue;
  const row=info.year?dated.get(`${info.title}:${info.year}`):titles.get(info.title);
  if(!row||skip.has(row[12]))continue;
  jobs.push({page,row,weight:(row[12].startsWith("tv:")?10:0)+(info.year?5:0)+row[8]});
}
jobs.sort((a,b)=>b.weight-a.weight);
const total=jobs.length,summary={};
if(Number(process.env.TRAILER_PAGES)>0)jobs.splice(Number(process.env.TRAILER_PAGES));
const deferred=total-jobs.length;
console.log({source,total});
if(process.argv.includes("--plan"))process.exit(0);
async function check({page,row}){
  if(skip.has(row[12]))return "duplicate";
  const html=await text(page);
  if(!html)return "unavailable";
  const meta=trailerMetadata(source,page,html);
  if(!meta)return "no-trailer";
  const {src,year}=meta;
  const refKey=`${catalogTitle(row)}:${year}`;
  if(refs.has(refKey)&&refs.get(refKey)!==meta.imdb)return "identifier";
  if(!matchesSource(row,src,page,year,meta))return "mismatch";
  if(used.has(src))return "duplicate";
  const clip=await probe(src);
  if(!clip)return "invalid-media";
  const proof={...meta,...clip};
  if(!validSourceClip(row,src,page,year,proof))return "mismatch";
  if(skip.has(row[12])||used.has(src))return "duplicate";
  fs.appendFileSync(output,JSON.stringify([row[12],src,page,year,proof])+"\n");
  skip.add(row[12]);used.add(src);
  return "ok";
}
let errors=0,streak=0;
async function worker(){
  while(!stopped&&jobs.length){
    const job=jobs.shift();
    let status;
    try {status=await check(job);streak=0}
    catch(e){
      status="error";
      if(++errors<4)console.log(job.row[12],e.cause?.code||e.message);
      if(++streak>=8)stopped=true;
    }
    const recorded=variants&&status==="mismatch"?"unconfirmed":status;
    fs.appendFileSync(journal,JSON.stringify([job.row[12],job.page,recorded])+"\n");
    summary[status]=(summary[status]||0)+1;
  }
}
await Promise.all([worker(),worker(),worker()]);
console.log({source,total,summary,stopped,remaining:jobs.length+deferred});
