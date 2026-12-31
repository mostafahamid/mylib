import {slugOf} from "./web.mjs";
import {nameKey,downloadPath} from "../donya_catalog.mjs";
const genres=new Map(Object.entries({
  "اکشن":"Action","ماجراجویی":"Adventure","انیمیشن":"Animation","کمدی":"Comedy","جنایی":"Crime",
  "مستند":"Documentary","درام":"Drama","خانوادگی":"Family","فانتزی":"Fantasy","تاریخی":"History",
  "ترسناک":"Horror","موزیکال":"Music","موسیقی":"Music","معمایی":"Mystery","رازآلود":"Mystery",
  "عاشقانه":"Romance","علمی تخیلی":"Science Fiction","هیجان انگیز":"Thriller","جنگی":"War",
  "وسترن":"Western","رئالیتی شو":"Reality","کودک":"Kids"
}));
const region=new Intl.DisplayNames("fa",{type:"region",fallback:"none"});
const countries=new Map();
for(let a=65;a<=90;a++)for(let b=65;b<=90;b++){
  const code=String.fromCharCode(a,b),name=region.of(code);
  if(name)countries.set(name,code);
}
for(const [n,c] of Object.entries({"آمریکا":"US","ایالات متحده آمریکا":"US","بریتانیا":"GB","انگلستان":"GB","انگلیس":"GB","کره جنوبی":"KR","کره شمالی":"KP","هنگ کنگ":"HK","هند":"IN","نیوزیلند":"NZ","آفریقای جنوبی":"ZA"}))countries.set(n,c);
const FA=/[\u0600-\u06FF]/,FA_WORD=/[\u0600-\u06FF]/;
const parts=s=>s.trim().replace(/^[\s\-–:،,]+|[\s\-–:،,]+$/g,"").replace(/\s+/g," ");
const count=s=>s;
// The source already normalized its slugs. Emulate that normalization so
// accented letters and "&" compare exactly as the source URL does.
export function slugKey(raw){
  const s=String(raw||"").normalize("NFD");let out="";
  for(const ch of s){
    if(/[\u0300-\u036f]/.test(ch)){out=out.slice(0,-1);continue}
    if(/[A-Za-z0-9]/.test(ch))out+=ch.toLowerCase();
  }
  return out;
}
function slugBase(slug,year,tv){
  let base=slug;
  for(let k=0;k<2;k++){
    base=base.replace(/-(?:با-کیفیت-)?(?:4k|2160p|1080p|720p|480p|بلوری|bluray|دوبله-فارسی)$/i,"");
    base=tv?base.replace(/-[1-9]$/,""):(year?base.replace(new RegExp(`-(?:${year}|none)(?:-[1-9])?$`),""):base);
  }
  return base.split("-").filter(t=>t&&!/[\u0600-\u06FF]/.test(t)).join("-");
}
function titleParts(title,year,tv,noYear=false){
  let text=String(title||"").replace(/\s+/g," ").replace(/[\u200e\u200f\u202a-\u202e]/g,"").trim()
    .split(/\s+(?:با کیفیت|با زیرنویس|همراه با|دوبله فارسی|بدون سانسور|زیرنویس فارسی)/)[0].trim();
  if(!tv&&year){
    text=text.replace(new RegExp(`\\s+${year}\\s*$`),"").trim();
    text=text.replace(new RegExp(`\\s*[-–]\\s*${year}\\s*$`),"").trim();
  }
  if(noYear)text=text.replace(/\s+None\s*$/,"").trim();
  return text;
}
function extractName(p,map,year,tv,slug,noYear=false){
  const text=titleParts(p.title,year,tv,noYear);
  const tokens=text.split(/\s+/).filter(Boolean);
  let start=tokens.findIndex(t=>/[A-Za-z0-9]/.test(t));
  if(start<0)return {why:"name"};
  const target=slugKey(slugBase(slug,year,tv));
  if(!target)return {why:"slug title"};
  const rest=tokens.slice(start);
  let k=-1;
  for(let n=1;n<=rest.length;n++){
    if(slugKey(rest.slice(0,n).join(" "))===target){k=n;break}
  }
  if(k<0){
    // Fallback for a title slug the source truncated: use the text before the
    // first Persian word. Validation below still requires matching the slug.
    const pe=rest.findIndex(t=>FA.test(t));
    k=pe>0?pe:rest.length;
  }
  let title=rest.slice(0,k).join(" ");
  let left=rest.slice(k),extended=false;
  // A Latin-only tail is part of the English title (e.g. text after a colon
  // that the source slug shortened). Do not absorb a Persian title that
  // happens to start with Latin letters (e.g. "OSS 117: ...").
  if(left.length&&!left.some(t=>FA.test(t))){
    if(slugKey(left.join(" "))!==target){title=rest.join(" ");extended=true}
    left=[];
  }
  title=parts(title);
  if(!title||title.length>175||/[<>{}\n]|https?:/i.test(title))return {why:"title"};
  let fa=parts(left.join(" ").replace(new RegExp(`\\b(?:19|20)\\d{2}\\b`,"g")," "));
  fa=fa.replace(/^(?:(?:فیلم|سریال|انیمیشن|انیمه|مستند|سینمایی|هندی|کره\s*ای|ترکی|چینی|ژاپنی|کرهای)\s+)+/,"").trim();
  fa=parts(fa);
  if(!FA.test(fa))fa="";
  if(fa.length>120||/[<>{}\n]|https?:/i.test(fa))fa="";
  const keyOk=slugKey(title)===target||(extended&&slugKey(title).startsWith(target));
  if(!keyOk)return {why:"slug title"};
  return {title,fa};
}
export function metadata(map,p){
  if(p?.status!==200||!p.title||!p.files?.length)return {why:"no downloads"};
  const slug=slugOf(map.page);
  if(!slug||p.page!==map.page||slugOf(p.canonical)!==slug||
    p.canonical.includes("/series/")!==map.page.includes("/series/"))return {why:"canonical"};
  const tv=map.type==="series";
  const fileInfo=p.files.map(u=>/^movies?\d*\/(\d{4})\/(tt\d{7,10})\//.exec(downloadPath(u))).filter(Boolean);
  const fileYears=new Set(fileInfo.map(m=>m[1])),fileIds=new Set(fileInfo.map(m=>m[2]));
  let dates=[...(tv?p.seriesYears||[]:p.years||[])].filter(v=>/^(?:19\d\d|20[012]\d)$/.test(v));
  const slugYear=+(slug.match(/-(19\d\d|20[012]\d)(?:-[1-9])?$/)||[])[1]||0;
  if(!dates.length&&!tv&&slugYear)dates=[String(slugYear)];
  if(!dates.length&&!tv&&fileYears.size===1)dates=[...fileYears];
  if(dates.length!==1||(tv?p.years:p.seriesYears)?.filter(v=>/^(?:19\d\d|20[012]\d)$/.test(v)).length)return {why:"year"};
  const year=+dates[0];
  const slugNone=/-(?:none)(?:-[1-9])?$/.test(slug);
  if(!tv&&!new RegExp(`(?:^|-)${year}(?:-|$)`).test(slug)&&!(slugNone&&fileYears.has(String(year))))return {why:"slug year"};
  const text=titleParts(p.title,year,tv,slugNone);
  if(tv?!/سریال/.test(text):/سریال|کالکشن/.test(text))return {why:"kind"};
  const names=extractName(p,map,year,tv,slug,slugNone);
  if(names.why)return names;
  const {title,fa}=names;
  const poster=map.image||p.image;
  const refs=new Set([p.imdb,poster?.match(/tt\d{7,10}/)?.[0],p.image?.match(/tt\d{7,10}/)?.[0]].filter(Boolean));
  for(const u of p.files){
    const tt=downloadPath(u).match(/\/(tt\d{7,10})\//)?.[1];
    if(tt)refs.add(tt);
  }
  if(fileIds.size>1||refs.size!==1)return {why:"IMDb"};
  if(refs.size!==1)return {why:"IMDb"};
  const imdb=refs.values().next().value;
  const g=[...new Set((p.genres||[]).map(n=>genres.get(n.replace(/‌/g," "))).filter(Boolean))];
  const oc=[...new Set((p.countries||[]).map(n=>countries.get(n)).filter(Boolean))];
  let summary=p.summary||"";
  if(summary.length>=240)summary=summary.slice(0,summary.lastIndexOf(" ",235))+"…";
  if(summary.length<32||!/[آ-ی]/.test(summary)||/[<>]|https?:|دنیای سریال|دانلود فیلم/.test(summary))summary="";
  return {type:map.type,title,fa,year,imdb,poster,g,oc,summary};
}
