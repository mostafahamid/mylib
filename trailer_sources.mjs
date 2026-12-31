// Only accept public trailer files that both the site and the Android player support.
const nameKey = value => String(value || "").normalize("NFKD").replace(/\p{M}/gu,"")
  .toLowerCase().replace(/&amp;/g,"&").replace(/&/g,"and").replace(/[^a-z0-9]/g,"");
const imdbId = link => /^https:\/\/(?:www\.)?imdb\.com\/title\/(tt\d{7,10})\/?$/.exec(link)?.[1];
const pages = {
  uptv: /^https:\/\/www\.uptvs\.com\/contents\/([a-z0-9%_-]+)\.html$/i,
  filmr: /^https:\/\/filmr\.ir\/([a-z0-9%_-]+)\/$/i
};
const mediaHosts = {
  uptv: /^https:\/\/trailer\.uptv\.ir\/trailer\/((?:[a-z0-9_.()-]|%20|%27)+)\.mp4$/i,
  filmr: /^https:\/\/load\.filespacer\.ir\/trailer\/(tt\d{7,10})\.mp4$/i
};

export function pageTitle(source,page) {
  const raw=pages[source]?.exec(page)?.[1];
  if(!raw)return null;
  let slug;
  try { slug=decodeURIComponent(raw); } catch { return null; }
  if(/[\/\\?#%\s]/.test(slug))return null;
  if(source==="filmr")slug=slug.replace(/-(?:dubbed-)?(?:movie|tv-series|series|animation|anime)(?:-download)?$/i,"");
  const dated=[...slug.matchAll(/(?:^|-)((?:19|20)\d{2})(?=-|$)/g)];
  if(dated.length>1)return null;
  const year=dated.length?Number(dated[0][1]):0;
  if(year)slug=slug.replace(new RegExp(`(?:^|-)${year}(?:-[1-9]$)?(?=-|$)`),"");
  const title=nameKey(slug);
  return title.length>=4?{title,year}:null;
}

export function catalogTitle(row) {
  const display=nameKey(row[0].replace(new RegExp(`\\b${row[1]}\\b`,"g"),""));
  const original=nameKey(row[15]);
  // Avoid a translated or truncated card being confused with a different work.
  if(!row[1]||original.length<4||display!==original)return "";
  return original;
}

function parsedObjects(html) {
  const out=[];
  for(const [,s] of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)){
    try {
      const ld=JSON.parse(s);
      for(const obj of [].concat(ld?.["@graph"]||ld))if(obj?.["@type"])out.push(obj);
    }catch{}
  }
  return out;
}

export function trailerMetadata(source,page,html) {
  const info=pageTitle(source,page);
  if(!info)return null;
  const objects=parsedObjects(html);
  const clips=[...new Set(Array.from(html.matchAll(/<(?:video|source)\b[^>]*?\s(?:src|data-src|source)=["'](https:\/\/[^"'<> ]+)["']/gi),m=>m[1])
    .filter(url=>mediaHosts[source].test(url)))];
  if(clips.length!==1)return null;
  const src=clips[0];
  if(source==="uptv"){
    const records=objects.filter(o=>["Movie","TVSeason","TVSeries"].includes(o["@type"])&&o.url===page);
    if(records.length!==1)return null;
    const o=records[0];
    if(o.trailer && (o.trailer["@type"]!=="VideoObject"||o.trailer.contentUrl!==src))return null;
    const imdb=imdbId(o.sameAs||o.partOfSeries?.sameAs);
    if(!imdb)return null;
    return {source,page,src,imdb,name:o.alternateName,year:Number(o.dateCreated),
      kind:o["@type"],embedded:o.trailer?.contentUrl===src};
  }
  const videos=objects.filter(o=>o["@type"]==="VideoObject"&&o.contentUrl===src);
  const imdb=html.match(/<a\b[^>]*\bhref=["']https:\/\/www\.imdb\.com\/title\/(tt\d{7,10})\/?["']/i)?.[1];
  const openGraph=html.match(/<meta\s+property=["']og:video["']\s+content=["']([^"']+)["']/i)?.[1];
  if(!imdb||openGraph!==src||videos.length!==1||!info.year)return null;
  const label=String(videos[0].name||"").split(/&bull;|•/)[0];
  const kind=/سریال/.test(label)?"TVSeries":/فیلم|انیمیشن/.test(label)?"Movie":null;
  const dated=new RegExp(`\\b${info.year}\\b`);
  if(!kind||!dated.test(label))return null;
  return {source,page,src,imdb,name:label.replace(dated,""),year:info.year,kind,embedded:true};
}

export function matchesSource(row,src,page,year,proof) {
  if(!proof||!Object.hasOwn(mediaHosts,proof.source)||!Number.isInteger(year)||year!==row[1]||
     year!==proof.year||page!==proof.page||src!==proof.src||!/^tt\d{7,10}$/.test(proof.imdb))return false;
  const info=pageTitle(proof.source,page), file=mediaHosts[proof.source].exec(src)?.[1];
  if(!info||!file||(info.year&&info.year!==year)||info.title!==catalogTitle(row)||nameKey(proof.name)!==info.title)return false;
  if(row[12].startsWith("imdb:") && row[12]!==`imdb:${proof.imdb}`)return false;
  const tv=row[12].startsWith("tv:")||(/^(local|imdb):/.test(row[12])&&(row[2]===1||row[14]>0));
  if(tv?!["TVSeason","TVSeries"].includes(proof.kind):proof.kind!=="Movie"||row[14]>0||row[2]===1)return false;
  if(proof.source==="filmr")return proof.embedded===true&&file===proof.imdb&&info.year===year;
  const base=decodeURIComponent(file);
  const withYear=new RegExp(`[._ -]${year}$`);
  // Some films use just Title + Year inside the /trailer/ directory. The
  // VideoObject and the HTML player must explicitly agree on this exact URL.
  if(!/[._ -](?:trailer|teaser)$/i.test(base)){
    return !tv&&proof.embedded===true&&withYear.test(base)&&nameKey(base.replace(withYear,""))===info.title;
  }
  const stem=base.replace(/[._ -](?:trailer|teaser)$/i,"").replace(/[._ -]official$/i,"");
  const title=tv?stem.replace(/[._ -](?:series|s(?:eason)?[._ -]?0?[1-9]\d?)$/i,""):stem;
  if(nameKey(title.replace(withYear,""))===info.title)return proof.embedded===true||info.year===year;
  const parts=title.trim().replace(/\s+-$/,"").split(/\s+-\s+/);
  return proof.embedded===true&&parts.length===2&&parts.every(p=>nameKey(p)===info.title);
}

export function validSourceClip(row,src,page,year,proof) {
  return matchesSource(row,src,page,year,proof)&&Number.isFinite(proof.seconds)&&
    proof.seconds>=10&&proof.seconds<=300&&Number.isSafeInteger(proof.bytes)&&
    proof.bytes>100000&&proof.bytes<250000000;
}

// Keep the stable source URL. Only follow the publisher's matching HTTPS CDN file.
export function trailerRedirect(source,src,location) {
  if(source!=="uptv"||!mediaHosts.uptv.test(src)||!location)return null;
  try {
    const url=new URL(location);
    if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash||url.search||
       !/^[a-z0-9-]+\.pishtazmovie\.ir$/.test(url.hostname)||
       !url.pathname.endsWith(new URL(src).pathname))return null;
    return url.href;
  }catch{return null}
}

// Inspect MP4 box headers only. A second range can locate moov after the mdat payload.
export async function inspectMp4(readRange) {
  let base=0,offset=0;
  let block=await readRange(0,2047);
  if(!block||block.buf.toString("ascii",4,8)!=="ftyp")return null;
  const {size}=block;
  if(!Number.isSafeInteger(size)||size<=100000||size>=250000000)return null;
  for(let i=0;i<16;i++){
    if(offset-base+48>block.buf.length){
      if(base!==0||size-offset<48)return null;
      base=offset;
      block=await readRange(base,Math.min(base+2047,size-1));
      if(!block||block.size!==size||block.buf.length<48)return null;
    }
    const b=block.buf,p=offset-base;
    let length=b.readUInt32BE(p);
    if(length===1)length=Number(b.readBigUInt64BE(p+8));
    if(!Number.isSafeInteger(length)||length<8||offset+length>size)return null;
    if(b.toString("ascii",p+4,p+8)==="moov"){
      if(length<48||b.toString("ascii",p+12,p+16)!=="mvhd")return null;
      const v=b[p+16];
      if(v>1)return null;
      const rate=b.readUInt32BE(p+(v?36:28));
      const ticks=v?Number(b.readBigUInt64BE(p+40)):b.readUInt32BE(p+32);
      const seconds=ticks/rate;
      return seconds>=10&&seconds<=300?{seconds,bytes:size}:null;
    }
    offset+=length;
  }
  return null;
}
