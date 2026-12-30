import {read,slugOf} from "./web.mjs";
import fs from "node:fs";
import {file} from "./web.mjs";

const root="../";
const data=fs.readFileSync(file(root+"site/data-index.js"),"utf8");
export const rows=JSON.parse(data.match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
const ids=new Set(rows.map(r=>r[12]));
const normalize=s=>String(s||"").replace(/&#(?:\d+|x[\da-f]+);/ig," ").replace(/&amp;/gi,"&").replace(/&/g," and ")
  .normalize("NFKD").replace(/\p{M}/gu,"").replace(/[يى]/g,"ی").replace(/ك/g,"ک").replace(/[آأإ]/g,"ا")
  .replace(/[۰-۹٠-٩]/g,c=>String(c.charCodeAt(0)&15)).toLowerCase();
export const en=s=>normalize(s).replace(/[^a-z0-9]/g,"");
export const fa=s=>normalize(s).replace(/[^\u0621-\u064a\u067E\u0686\u0698\u06AF\u06CC\u06A9]/g,"");
const withoutYear=s=>String(s||"").replace(/\b(?:19\d\d|20[012]\d)\b/g," ");
const byName=new Map(),byImdb=new Set();
function add(k,year=0){
  if(!k||k.length<2)return;
  if(!byName.has(k))byName.set(k,new Set());
  byName.get(k).add(+year||0);
}
function record(title,year){
  const clean=withoutYear(title).replace(/(?:فصل|قسمت)\s*[۰-۹\d]+/g,"").replace(/(?:کیفیت|نسخه)\s*(4k|full hd|blu-?ray)/ig,"");
  add(en(clean),year);
  add(en(title),year);
  add(fa(clean.replace(/^(دانلود\s*)?(فیلم|انیمیشن|انیمه|سریال)\s+/, "")),year);
}
for(const r of rows)for(const t of [r[0],r[15],r[16],r[17]])if(t)record(t,r[1]);
for(const [k,item] of Object.entries(read(root+"tmdb_cache.json").items)){
  if(!item?.id||!ids.has(item.m+":"+item.id))continue;
  for(const name of [item.on,item.n,k.split(":")[1]])if(name)record(name,item.y);
}
for(const src of ["f2mland_links","f2mreel_links","zardfilm_links","local_links","documentary_links","reel_restored"]){
  for(const item of Object.values(read(root+src+".json"))){
    if(/^tt\d{7,10}$/.test(item.imdb))byImdb.add(item.imdb);
    for(const name of [item.title,item.title_fa])if(name)record(name,item.year);
    const ref=String(item.image||"").match(/(tt\d{7,10})\b/)?.[1];
    if(ref)byImdb.add(ref);
  }
}
export function known(key,year){
  const years=byName.get(key);
  return !!years&&(!year||years.has(0)||[...years].some(y=>Math.abs(y-year)<=1));
}
export const hasImdb=id=>byImdb.has(id);
export function slugInfo(page){
  const slug=slugOf(page).replace(/-(?:با-کیفیت-)?(?:4k|بلوری|bluray|دوبله-فارسی)$/i,"");
  const year=+(slug.match(/-((?:19\d\d|20[012]\d))(?:-[1-9])?$/)?.[1]||0);
  const base=year?slug.replace(new RegExp(`-${year}(?:-[1-9])?$`),""):slug;
  return {key:en(base),year};
}
export function classify({page,image,type}){
  const id=image?.match(/(tt\d{7,10})\b/)?.[1];
  if(id&&hasImdb(id))return "imdb";
  const {key,year}=slugInfo(page);
  if(known(key,type==="series"?0:year))return "name";
  return "review";
}
