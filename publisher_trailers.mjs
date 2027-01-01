// The publisher URL is permanent. A redirect can have a short-lived CDN signature;
// only use it to inspect this MP4 and never put it in the catalog.
import {inspectMp4} from "./trailer_sources.mjs";
import {nameKey} from "./donya_catalog.mjs";

const f2m=/^https:\/\/[a-z0-9]{8,40}\.abrtech\.top\/[a-z0-9]+\/(?:Series(?:_\d+)?|Film|Movie|Trailers)\/[^?#]+\.mp4$/i;
const film2movie=/^https:\/\/(?:cdn\.ftk\.pw\/dl\d*|dl\d*\.ftk\.pw)\/(?:film|trailer)\/[a-z0-9._%()-]+\.mp4$/i;
const zard=/^https:\/\/d\.tarahipro\.ir\/(?:trailers(?:-fa)?|(?:99|14\d\d)(?:-\d+)?)\/[^?#]+\.mp4$/i;
const cleanPath=path=>{
  try {
    const decoded=decodeURIComponent(path);
    return !/[\x00-\x1f%?#\\<>"`]|\.\.(?:\/|$)|\/\.\/|\/\//.test(decoded)&&!/%2f/i.test(path);
  } catch { return false; }
};
export function publisherFile(src) {
  if(typeof src!=="string"||!src.startsWith("https://")||src.length>1500)return null;
  const kind=f2m.test(src)?"f2m":zard.test(src)?"zardfilm":film2movie.test(src)?"film2movie":null;
  if(!kind)return null;
  try {
    const url=new URL(src);
    if(url.href!==src||!cleanPath(url.pathname))return null;
    const file=decodeURIComponent(url.pathname.split("/").at(-1));
    if(/(?:^|[. _-])(?:S\d{1,3}[. _-]*)?E(?:p(?:isode)?)?\d{1,4}(?:[. _-]|$)|(?:^|[. _-])(?:sample|full[._ -]?movie|music[._ -]?video|soundtrack|behind[._ -]the[._ -]scenes)(?:[. _-]|$)/i.test(file))return null;
    return kind;
  }catch{return null}
}
export function publisherRedirect(src,from,location) {
  const kind=publisherFile(src);
  if(!location||!kind)return null;
  try{
    const next=new URL(location);
    if(next.protocol!=="https:"||next.username||next.password||next.port||next.hash||
       !cleanPath(next.pathname))return null;
    const a=new URL(src),b=new URL(from);
    if(kind==="film2movie"){
      const m=a.pathname.match(/^\/(dl\d*)(\/.+)$/);
      if(from!==src||a.hostname!=="cdn.ftk.pw"||!m||next.hostname!==m[1]+".ftk.pw"||next.pathname!==m[2])return null;
    }else if(kind==="f2m") {
      if(next.search||next.pathname!==a.pathname||
         !/^[a-z0-9-]+\.(?:pebblecdn\.ir|324902\.ir\.cdn\.ir)$/.test(next.hostname))return null;
    }else if(from===src){
      if(next.origin!=="https://karban.my"||next.search||!/^\/api\/delivery\/[\w-]+$/.test(next.pathname))return null;
    }else{
      if(b.origin!=="https://karban.my"||!/^fam\d+\.fam\.ir$/.test(next.hostname)||
         decodeURIComponent(next.pathname.split("/").at(-1))!==decodeURIComponent(a.pathname.split("/").at(-1)))return null;
    }
    return next.href;
  }catch{return null}
}

export async function probePublisher(src,get) {
  if(!publisherFile(src))throw Error("source");
  let url=src;
  return inspectMp4(async(first,last)=>{
    for(let hop=0;hop<=4;hop++){
      const r=await get(url,{Range:`bytes=${first}-${last}`,"Accept-Encoding":"identity"});
      try{
        if([301,302,303,307,308].includes(r.status)){
          const next=publisherRedirect(src,url,r.headers.get("location"));
          if(!next||next===url)throw Error("redirect");
          url=next;
          continue;
        }
        if(r.status!==206)throw Error("HTTP "+r.status);
        const range=new RegExp(`^bytes ${first}-${last}/(\\d+)$`).exec(r.headers.get("content-range"));
        const mime=(r.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();
        // Fam serves some working MP4 trailers as generic attachments. Require
        // the publisher redirect, exact range, ftyp and moov/mvhd in that case too.
        const binary=mime==="application/octet-stream"&&publisherFile(src)==="zardfilm"&&
          /^fam\d+\.fam\.ir$/.test(new URL(url).hostname)&&/^\/trailers(?:-fa)?\//.test(new URL(src).pathname);
        if(!range||Number(r.headers.get("content-length"))!==last-first+1||
           (mime!=="video/mp4"&&!binary)||
           (r.headers.get("content-encoding")||"identity")!=="identity")throw Error("range");
        const buf=Buffer.from(await r.arrayBuffer());
        if(buf.length!==last-first+1)throw Error("truncated");
        return {buf,size:Number(range[1])};
      }finally{if(r.body&&!r.bodyUsed)await r.body.cancel().catch(()=>{});}
    }
    throw Error("redirect-limit");
  });
}

const decode=s=>String(s||"").replace(/&#(\d{1,7});/g,(_,n)=>+n<=0x10ffff?String.fromCodePoint(+n):"")
  .replace(/&(?:quot|apos|nbsp);/g," ").replace(/&amp;/g,"&");
const key=s=>nameKey(decode(s));
const localName=s=>decode(s).normalize("NFKC").replace(/ي/g,"ی").replace(/ك/g,"ک")
  .replace(/[^\p{Script=Arabic}]/gu,"").replace(/[۰-۹٠-٩]/g,"");
const partNames=s=>[s,...decode(s).split(/\s*\/\s*/)].map(key).filter(Boolean);
const isSeries=row=>row[12].startsWith("tv:")||row[2]===1||row[14]>0;
const singleYear=/\b(?:19|20)\d\d\b/;
const lastYear=/\s+((?:19|20)\d{2})\s*$/;
function datedHeading(text){
  const end=text.match(lastYear);
  if(!end)return {name:text,year:0};
  const year=+end[1];
  let name=text.slice(0,end.index).trim();
  if(name.endsWith(" "+year))name=name.slice(0,-5).trim();
  return {name,year};
}
function samePage(page,canonical,source){
  try{
    const p=new URL(page),c=new URL(canonical);
    if([p,c].some(u=>u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||
       !cleanPath(u.pathname)))return false;
    if(decodeURIComponent(p.pathname)!==decodeURIComponent(c.pathname))return false;
    if(source==="f2m")return /^www\.f2m(?:land|reel)\.top$/.test(p.hostname)&&
      (c.hostname===p.hostname||c.hostname==="www.myf2ms.top")&&/^\/(?:\d+|series)\/[^/]+\/$/.test(p.pathname);
    if(source==="film2movie")return p.hostname==="www.film2movie.asia"&&p.hostname===c.hostname&&
      /^\/\d+\/[^/]+\/$/.test(p.pathname);
    return p.hostname==="zardfilm.in"&&p.hostname===c.hostname&&/^\/(?:movie|series)\/[^/]+\/$/.test(p.pathname);
  }catch{return false}
}
function filenameMatches(src,kind,titles,year,imdb,tv){
  const path=decodeURIComponent(new URL(src).pathname);
  const ids=Array.from(path.matchAll(/(?:^|\/)(tt\d{7,10})(?=\/|\.mp4$)/gi),m=>m[1]);
  if(ids.some(id=>id!==imdb))return false;
  if(kind==="f2m"){
    if(tv&&/\/(?:Movie|Film)\/(?!Trailer\/)/i.test(path)||!tv&&/\/Series(?:_\d+)?\//i.test(path))return false;
    if(imdb&&path.endsWith("/Trailers/"+imdb+".mp4"))return true;
  }
  let file=path.split("/").pop().replace(/\.mp4$/i,"");
  const fa=file.match(/^(.+)-((?:19|20)\d{2})-\d{3,9}-\d+\.fa$/i);
  if(fa){
    return kind==="zardfilm"&&path.startsWith("/trailers-fa/")&&+fa[2]===year&&titles.has(key(fa[1]));
  }
  const marker=/[._ -]+(?:trailer|teaser|t|preview|trailler|seasonteaser|tr)(?:[._ -]?\d{1,2})?$/i;
  if(!marker.test(file)&&!/[._ -]vi\d+$/i.test(file)&&!/\/trailers\//i.test(path)&&
     !(kind==="f2m"&&tv&&imdb&&/[._ -]s\d{1,2}$/i.test(file)))return false;
  for(let i=0;i<8;i++){
    if(titles.has(key(file)))return true;
    let next=file.replace(marker,"").replace(/[._ -]+(?:official|final|special|main|character|action|vi\d+)$/i,"")
      .replace(/^official[._ -]+/i,"");
    if(tv)next=next.replace(/[._ -]+(?:s(?:eason)?[._ -]?\d{1,2}|series)$/i,"");
    if(year)next=next.replace(new RegExp(`[._ -]+${year}$`),"");
    if(next===file)break;
    file=next;
  }
  return titles.has(key(file));
}

// For an undated card require a unique file association with the actual post,
// plus a dated heading, its IMDb ID and a matching trailer filename.
export function publisherIssue(row,src,page,year,p){
  const kind=publisherFile(src);
  if(!kind||!p||p.publisher!==kind||p.id!==row[12]||p.page!==page||p.src!==src||
     p.status!==200||p.warning!==false||p.id==="local:bc31d0f4a6a60168dc0b"||
     !samePage(page,p.canonical,kind))return "page";
  const anchored=p.anchor===true&&year>0&&/^tt\d{7,10}$/.test(p.ref)&&p.imdb?.[0]===p.ref;
  if(!Number.isSafeInteger(p.matchedLinks)||p.matchedLinks<0||(!p.matchedLinks&&p.matchedPoster!==true&&!anchored))return "association";
  if(!Number.isInteger(year)||row[1]!==year||(year!==0&&(year<1900||year>2099))||
     typeof p.heading!=="string"||!p.heading||typeof p.sourceTitle!=="string"||!p.sourceTitle||
     typeof p.label!=="string"||!p.label||row[2]===4)return "card";
  if(!Array.isArray(p.imdb)||p.imdb.length>1)return "imdb";
  const imdb=p.imdb[0];
  if((imdb&&!/^tt\d{7,10}$/.test(imdb))||(p.ref&&p.ref!==imdb)||
     (p.id.startsWith("imdb:")&&p.id!=="imdb:"+imdb))return "imdb";
  const tv=isSeries(row);
  if(tv&&p.id.startsWith("movie:"))return "type";
  const {name,year:date}=datedHeading(p.heading);
  if((year&&year!==date)||(!year&&(!p.id.startsWith("local:")||!p.matchedLinks||!imdb||!date)))return "year";
  if(kind==="film2movie"){
    if(!anchored||tv||!/^دانلود (?:فیلم|انیمیشن|انیمه|مستند) /.test(p.heading)||p.label!=="Trailer")return "source";
    const base=decodeURIComponent(new URL(src).pathname.split("/").pop());
    const suffix=new RegExp(`[._ -]${year}(?:[._ -](?:360|480|720|1080)p)?[._ -]Trailer[._ -]Film2Movie[._ -][a-z]+\\.mp4$`,"i");
    if(!suffix.test(base)||key(base.replace(suffix,""))!==key(row[15])||
       key(decodeURIComponent(new URL(page).pathname.split("/").at(-2)))!==key(row[15])+year)return "filename";
  }else if(kind==="f2m"){
    if(!imdb||p.label!=="trailerModal"||(!p.matchedLinks&&!p.ref))return "source";
    if(new URL(page).pathname.startsWith("/series/")!==tv)return "type";
  }else{
    if(!/(?:تریلر|تیزر|پیش نمایش)/.test(p.label)||/(?:قسمت|موزیک|آهنگ|موسیقی|پشت صحنه)/.test(p.label)||
       /(?:قسمت|فصل)\s/.test(p.heading))return "label";
    const series=/سریال/.test(p.sourceTitle)||new URL(page).pathname.startsWith("/series/");
    if(series!==tv||(!imdb&&!p.matchedPoster))return "type";
    if(!/\/trailers(?:-fa)?\//.test(src)&&!imdb)return "source";
  }
  const printed=decode(row[0]).replace(/(?:فصل|قسمت)\s*[\d۰-۹]+(?:\s*(?:تا|و|,)\s*[\d۰-۹]+)*/g," ");
  const visibleText=printed.replace(new RegExp(`\\b${date}\\b`,"g"),"");
  const visible=[...partNames(visibleText),...partNames(visibleText.replace(/^[^a-zA-Z]+(?=[a-zA-Z])/,"")
    .replace(/\p{Script=Arabic}.*$/u,""))];
  const originals=partNames(row[15]);
  const names=partNames(name);
  const titles=new Set();
  for(const k of names){
    if(k.length<3&&!(imdb&&p.ref&&k.length&&date&&p.matchedLinks))continue;
    if(!key(p.sourceTitle).includes(k))continue;
    if(originals.includes(k)&&(visible.includes(k)||(!visible.length&&p.matchedPoster))){
      titles.add(k);
      if(k.length>=10&&name.includes("&"))titles.add(key(name.replaceAll("&","")));
    }
  }
  // Some Persian-only cards lack the Latin subtitle printed in the publisher's header.
  if(!titles.size&&kind==="zardfilm"&&!originals.length&&p.matchedPoster&&p.matchedLinks&&
     localName(printed).length>=5&&localName(printed)===localName(name)&&localName(p.label.replace(/^(?:تریلر|تیزر)\s+/,""))===localName(name)){
    for(const k of names)if(k.length>=5)titles.add(k);
  }
  if(!titles.size)return "title";
  const displayedYears=Array.from(printed.matchAll(new RegExp(singleYear.source,"g")),m=>+m[0]);
  if(displayedYears.length&&date&&!displayedYears.includes(date)&&!titles.has(key(printed)))return "display-year";
  if(kind!=="film2movie"&&!filenameMatches(src,kind,titles,date,imdb,tv))return "filename";
  if(!Number.isFinite(p.seconds)||p.seconds<10||p.seconds>300||
     !Number.isSafeInteger(p.bytes)||p.bytes<=100000||p.bytes>=250000000)return "media";
  return null;
}
