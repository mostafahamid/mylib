// Import file URLs published in a title's download box. Folders and title
// pages are metadata, never media. Never infer the next episode's filename.
export const nameKey = s => String(s || "").normalize("NFKD").replace(/\p{M}/gu,"")
  .toLowerCase().replace(/ı/g,"i").replace(/ß/g,"ss").replace(/æ/g,"ae").replace(/œ/g,"oe")
  .replace(/[øłđ]/g,c=>({ø:"o",ł:"l",đ:"d"}[c]))
  .replace(/&#(?:\d+|x[\da-f]+);/g," ").replace(/&amp;/g,"&")
  .replace(/&/g,"and").replace(/[^a-z0-9]/g,"");

export function titleKey(text,year) {
  const clean=String(text||"").replace(/(?:فصل|قسمت)\s*[\d۰-۹]+/g,"")
    .replace(/(?:با کیفیت|دوبله فارسی|زیرنویس فارسی).*$/,"").trim();
  return nameKey(year?clean.replace(new RegExp(`\\b${year}\\b(?!.*\\b${year}\\b)`)," "):clean);
}

const hosts=/^dls\d{0,2}\.(?:[a-z0-9-]+\.)+(?:top|icu|site|online|xyz|com|net|org)$/i;

export function downloadPath(url) {
  try {
    const u=new URL(url);
    if(u.href!==url||u.protocol!=="https:"||!hosts.test(u.hostname)||u.search||u.hash||
       u.username||u.password||u.port||!/^\/(?:dl\d+\/)?DonyayeSerial\//.test(u.pathname))return "";
    const path=decodeURIComponent(u.pathname);
    if(/[\\?#%<>"\x00-\x1f]/.test(path)||path.includes("..")||/%2f/i.test(url))return "";
    return path.replace(/^\/(?:dl\d+\/)?DonyayeSerial\//,"");
  }catch{return ""}
}

export function resolution(text) {
  const m=String(text).match(/(?:^|[^0-9])((?:2160|1080|720|576|540|480|360)p|4k)(?![a-z0-9])/i);
  return m ? m[1].toLowerCase().replace("4k","2160p") : "";
}

export function editionKey(quality,dub,sub,season=0,episode=0) {
  return [season,episode,resolution(quality),dub?"dub":sub||"unknown"].join(":");
}

export function parseFile(url,entry) {
  const path=downloadPath(url);
  if(!/\.(?:mkv|mp4|m4v)$/i.test(path)||!/^tt\d{7,10}$/.test(entry.imdb)||
     !Number.isInteger(entry.year)||entry.year<1900||entry.year>new Date().getFullYear()+1)return null;
  const file=path.split("/").pop();
  const quality=resolution(file)||(entry.type==="series"&&resolution(path.split("/").at(-2)));
  if(!quality||/(?:^|[. _-])(?:sample|teaser|trailer|extras?|preview|behind[. _-]the[. _-]scenes|hdcam|hdts|camrip|telesync)(?:[. _-]|$)/i.test(file))return null;
  let season=0,episode=0,category;
  if(entry.type==="movie"){
    const m=/^movies?\d*\/(\d{4})\/(tt\d+)\/([^/]+)\/[^/]+$/i.exec(path);
    if(!m||Number(m[1])!==entry.year||m[2]!==entry.imdb)return null;
    // A numbered sequel can include "Part 2" in its full title before the year.
    const split=/\b(?:part|cd|disc)[._ -]?\d+\b/i;
    const yearAt=file.indexOf(`.${entry.year}.`);
    const fullTitle=yearAt>0&&nameKey(file.slice(0,yearAt))===nameKey(entry.title);
    if(split.test(fullTitle?file.slice(yearAt):file)||/S\d{1,2}[. _-]?E\d+/i.test(file))return null;
    const dated=file.match(/[._ -]((?:19|20)\d{2})(?=[._ -])/g);
    // Keep an already published URL with an explicit mismatch warning.
    const mismatch=entry.imdb==="tt0461694"&&file==="Father.of.Flies.2021.480p.BrRip.SoftSub.DonyayeSerial.mkv";
    if(!mismatch&&dated&&!dated.some(s=>Math.abs(+s.slice(1)-entry.year)<=1))return null;
    if(entry.imdb==="tt15782690"&&/^Absolution\.2024\./i.test(file))return null;
    category=m[3];
  }else if(entry.type==="series"){
    const m=/^series\d*\/([^/]+)\/([^/]+)\/S(\d{1,2})\/(?:[^/]+\/)?[^/]+$/i.exec(path);
    const ep=/^(.+?)[. _-]S(\d{1,2})[._ -]?E(\d{1,3})(?=[. _-])(?![-. ]E?\d{1,3}\b)/i.exec(file);
    if(!m||!ep||!+ep[2]||!+ep[3]||+m[3]!==+ep[2])return null;
    if(m[1]!==entry.imdb){
      // Older season paths use the full show name instead of an IMDb ID.
      const key=nameKey(entry.title);
      if(/^tt\d+$/i.test(m[1])||key.length<5||nameKey(m[1])!==key||nameKey(ep[1])!==key)return null;
    }
    season=+ep[2];episode=+ep[3];
    category=m[2];
  }else return null;
  const mode=nameKey(category);
  const dub=mode==="dubbed"||mode==="dub";
  const sub=mode==="nosub"?"nosub":mode==="hardsub"?"hard":["softsub","sofsub","softub"].includes(mode)?"soft":"";
  if(!dub&&!sub)return null;
  if(!dub&&/dubbed/i.test(file)||sub==="nosub"&&/(?:soft|hard)sub/i.test(file))return null;
  const codec=/x265|hevc/i.test(file)?" x265":"";
  return {url,season,episode,dub,sub,quality:quality+codec,key:editionKey(quality,dub,sub,season,episode)};
}

// Use the editions that readers can actually see, including the backup
// link. In a dubbed-only movie the first URL occurs in both d and dub.
export function existingEditions(rec) {
  const entries=new Set(),urls=new Set();
  const dubbed=new Set((rec.dub||[]).map(l=>l[0]));
  const add=([url,q,sub,dub],season=0,episode=0)=>{
    urls.add(url);
    if(/\.(?:mka|aac|mp3|srt|zip)(?:[?#]|$)/i.test(url)||/صوت دوبله/.test(q))return;
    const quality=resolution(q)||resolution(url.split(/[?#]/)[0].split("/").pop());
    if(!quality)return;
    entries.add(editionKey(quality,dub||dubbed.has(url),sub,season,episode));
  };
  for(const l of [...rec.d||[],...rec.dub||[],rec.alt])if(l)add(l);
  for(const [s,eps] of rec.s||[])for(const [e,ls] of eps)for(const l of ls)add(l,s,e);
  return {entries,urls};
}

export function selectFiles(entry,rec={}) {
  const {entries,urls}=existingEditions(rec);
  const checked=new Set(entry.checked||[]);
  const selected=new Map();
  for(const url of entry.files){
    if(urls.has(url))continue;
    const f=parseFile(url,entry);
    if(!f||entries.has(f.key))continue;
    f.downloadOnly=!checked.has(url);
    const prev=selected.get(f.key);
    if(!prev||(prev.downloadOnly&&!f.downloadOnly))selected.set(f.key,f);
  }
  return [...selected.values()].sort((a,b)=>Number(a.downloadOnly)-Number(b.downloadOnly)||
    parseInt(b.quality)-parseInt(a.quality)||a.url.localeCompare(b.url));
}

export function attachFiles(rows,entries,serialize=l=>[l.u,l.q,l.sub||"",l.d]) {
  const byId=new Map(rows.map(r=>[r.id,r]));
  const names=new Set();
  const ref=(type,title,year)=>`${type}:${title}:${year||0}`;
  for(const r of rows){
    if(r.type==="collection"||/^کالکشن/.test(r.t||""))continue;
    const type=r.cur.episodic||r.type==="series"?"series":"movie";
    const y=r.y||r.tm?.y;
    for(const k of [titleKey(r.t,y),nameKey(r.tm?.on),nameKey(r.tm?.n)])if(k)names.add(ref(type,k,y));
  }
  const stats={added:0,expanded:0,files:0,checked:0};
  for(const entry of entries){
    let r=byId.get(entry.target);
    const series=entry.type==="series";
    const key=nameKey(entry.title);
    if(entry.target){
      const y=r?(r.y||r.tm?.y||0):0;
      const seasonYear=series&&entry.imdb==="tt0759364"&&entry.target==="local:f4cc65004807990b01fc"&&nameKey(entry.title)==="americasgottalent";
      if(!r||(y&&Math.abs(y-entry.year)>1&&!seasonYear)||!!(r.cur.episodic||r.type==="series")!==series)continue;
    }else{
      // Reviewed homonyms: the US short series and the historical miniseries
      // are distinct from the existing Stranger and The Evil Lawyer downloads.
      const distinct=series&&entry.archiveOnly===true&&entry.files.length===0&&
        ((entry.imdb==="tt10681780"&&key==="thestranger"&&entry.year===2020)||
         (entry.imdb==="tt0346293"&&key==="hitlertheriseofevil"&&entry.year===2003));
      if(!key||!entry.poster||byId.has("imdb:"+entry.imdb)||
        (!distinct&&(names.has(ref(entry.type,key,entry.year))||names.has(ref(entry.type,key,0)))))continue;
      const fallback=/^tt\d{7,10}$/.test(entry.imdb)&&entry.poster===`https://images.metahub.space/poster/small/${entry.imdb}/img`;
      if(!fallback&&!/^https:\/\/donyayeserial-new1\.top\/wp-content\/uploads\/\d{4}\/\d{2}\/[\w.-]+\.(?:webp|jpg|jpeg|png)$/i.test(entry.poster))continue;
      r={t:`${entry.title} ${entry.year}`,type:entry.type,tfa:entry.fa||"",post:entry.poster,
        id:"imdb:"+entry.imdb,y:entry.year,summary:entry.summary||"",links:[],
        cur:{episodic:series,main:[],dub:[],seasons:[]},donya:entry};
    }
    const c=r.cur;
    const tuple=l=>[l.u,l.q,l.sub||"",l.d];
    const current=c.episodic?{s:c.seasons}:{d:c.main.map(serialize),dub:c.dub.map(serialize),alt:c.alt&&serialize(c.alt)};
    const files=selectFiles(entry,current);
    if(!files.length){
      // Only explicitly reviewed metadata can enter the linkless archive.
      // A folder is not an episode, and an empty season list hides the UI notice.
      if(entry.archiveOnly===true&&!entry.target&&!entry.files.length&&
        /^(movie|series)$/.test(entry.type)&&/^tt\d{7,10}$/.test(entry.imdb)&&
        Number.isInteger(entry.year)&&entry.year>=1900&&entry.year<=new Date().getFullYear()+1){
        c.episodic=false;
        rows.push(r);
        byId.set(r.id,r);
        names.add(ref(entry.type,key,entry.year));
        stats.archive=(stats.archive||0)+1;
      }
      continue;
    }
    // Keep previous unnumbered downloads when a series gets its first
    // numbered episodes. Season/episode zero is the UI's loose-links group.
    if(series&&!c.episodic){
      const loose=new Map();
      for(const link of [...c.main,...c.dub,c.alt].filter(Boolean)){
        const tuple=serialize(link);
        if(c.dub.includes(link))tuple[3]=1;
        loose.set(link.u,tuple);
      }
      c.seasons=loose.size?[[0,[[0,[...loose.values()]]]]]:[];
    }
    if(!entry.target){
      rows.push(r);
      byId.set(r.id,r);
      names.add(ref(entry.type,key,entry.year));
      stats.added++;
    }else stats.expanded++;
    if(!r.links.length)r.donyaOnly=true;
    for(const f of files){
      const {url,season,episode,quality,dub,sub,downloadOnly}=f;
      const warning=entry.imdb==="tt0461694"&&url.includes("/Father.of.Flies.")?" · نام فایل با عنوان هم‌خوانی ندارد":"";
      const q=quality+warning+(downloadOnly?" · دریافت فایل تأیید نشد":"");
      const link={u:url,q,l:sub,d:Number(dub),sub,downloadOnly};
      r.links.push(link);
      stats.files++;
      if(!downloadOnly)stats.checked++;
      if(!series){
        (dub?c.dub:c.main).push(link);
        continue;
      }
      c.episodic=true;
      c.seasons||=[];
      let s=c.seasons.find(x=>x[0]===season);
      if(!s)c.seasons.push(s=[season,[]]);
      let ep=s[1].find(x=>x[0]===episode);
      if(!ep)s[1].push(ep=[episode,[]]);
      ep[1].push([...tuple(link),...(downloadOnly?["download"]:[])]);
    }
    if(series){
      c.seasons.sort(([a],[b])=>Number(!a)-Number(!b)||a-b);
      for(const [,eps] of c.seasons)eps.sort(([a],[b])=>a-b);
    }else if(!c.main.length&&c.dub.length)c.main.push(c.dub[0]);
  }
  return stats;
}
