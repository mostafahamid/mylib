// Import checked public trailer URLs, never a download or a search result page.
import fs from "node:fs";
import {pathToFileURL} from "node:url";
import {validSourceClip} from "./trailer_sources.mjs";
import {publisherIssue} from "./publisher_trailers.mjs";

const normalize = s => String(s || "").normalize("NFKD").replace(/\p{M}/gu,"")
  .toLowerCase().replace(/&/g,"and").replace(/[^a-z0-9]/g,"");
function names(row) {
  const display = row[0].replace(/\b(?:19|20)\d{2}\b/g,"");
  return new Set([row[15], display, row[17]].filter(s=>typeof s==="string")
    .map(normalize).filter(Boolean));
}
export function exactPreview(row,entry) {
  if (!entry || !row[1] || entry[0] !== row[1] || !entry[1].length) return false;
  const titles = names(row);
  return entry[1].every(([path])=>{
    const [type,slug] = path.split("/");
    if (row[12].startsWith("tv:") && type!=="show") return false;
    if (row[12].startsWith("movie:") && type!=="movie") return false;
    return titles.has(normalize(slug));
  });
}
// A regional Apple TV result is eligible only after the page's own content ID,
// schema, heading, date and complete, short HLS playlist have been checked.
export function verifiedStorePreview(row,result) {
  if(!row||!result||result.status!=="ok"||result.id!==row[12]||
     !Number.isInteger(row[1])||row[1]<1900||row[1]>2099||result.year!==row[1]||
     !Number.isFinite(result.seconds)||result.seconds<10||result.seconds>300||
     !/^[a-z]{2}$/.test(result.cc)||!/^[a-z0-9]{10,40}$/.test(result.code)||
     !/^(movie|show)\/[a-zA-Z0-9._%-]+$/.test(result.path))return false;
  const tv=row[12].startsWith("tv:")||row[2]===1||row[14]>0;
  if(row[2]===4||tv!==result.path.startsWith("show/")||tv&&row[12].startsWith("movie:"))return false;
  let slug;
  try{slug=decodeURIComponent(result.path.split("/")[1])}catch{return false}
  const name=normalize(row[15]);
  if(name.length<3||typeof result.name!=="string"||normalize(result.name)!==name||
     /[%/\\?#\s]/.test(slug)||normalize(slug)!==name)return false;
  // Old card metadata can point at a similarly named TMDB item. For these
  // cards also require the name printed to the reader to agree.
  const displayed=normalize(row[0].replace(new RegExp(`\\b${row[1]}\\b(?!.*\\b${row[1]}\\b)`),""));
  if(!row[12].startsWith("imdb:")&&displayed!==name)return false;
  if(!/^https:\/\/play-edge\.itunes\.apple\.com\/WebObjects\/MZPlayLocal\.woa\/hls\/(?:subscription\/)?playlist\.m3u8\?[a-zA-Z0-9&=._%-]+$/.test(result.src))return false;
  const params=new URL(result.src).searchParams;
  return params.get("cc")===result.cc.toUpperCase()&&/^\d+$/.test(params.get("a"))&&
    /^\d+$/.test(params.get("id"))&&[...params.keys()].every(k=>params.getAll(k).length===1&&
      ["cc","a","id","l","aec","isExternal","brandId","svcId"].includes(k));
}
function seriesClip(row,title,src,page,year,file,media){
  // A series trailer without a year in its filename must be cross-linked from
  // two year-specific pages, including the actual VideoObject for this MP4.
  if(!row[12]?.startsWith("tv:") || normalize(row[15])!==title || title.length<4 ||
     media?.["@type"]!=="TVSeries" || media.url!==page || media.dateCreated!==String(year) ||
     normalize(media.alternateName)!==title)return false;
  const video=media.video;
  const url=`https://www.doostihaa.com/video/${page.split("/").pop().slice(0,-5)}/`;
  if(media.subjectOf?.url!==url || video?.["@type"]!=="VideoObject" ||
     video.url!==url || video.contentUrl!==src || typeof video.name!=="string" ||
     !Number.isFinite(media.seconds) || media.seconds<10 || media.seconds>300)return false;
  const dated=new RegExp(`\\b${year}\\b`);
  if(!dated.test(video.name)||normalize(video.name.replace(dated,""))!==title)return false;
  const suffix=/\.(?:(?:TV\.)?Series\.|Official\.|S01\.|Season\.1\.|Seasons\.1-\d{1,2}\.)?Trailer$/i;
  return suffix.test(file) && normalize(file.replace(suffix,""))===title;
}
export function directMatch(row,src,page,year,media) {
  if(media?.publisher)return publisherIssue(row,src,page,year,media)===null;
  if (row[1]!==year || !Number.isInteger(year) || year<1900 || year>2099) return false;
  if(media?.source)return validSourceClip(row,src,page,year,media);
  const slug = new RegExp(`^https://www\\.doostihaa\\.com/post/\\d+/\\d+/\\d+/([a-z0-9-]+)-${year}(?:-((?:19|20)\\d{2}))?\\.html$`,"i").exec(page);
  const file = /^https:\/\/dl\.irdanlod\.top\/Teaser\/([a-z0-9._-]+(?:%20\d{4}\.(?:teaser|trailer))?)\.mp4$/i.exec(src);
  if (!slug || !file) return false;
  if (slug[2] && (!row[12]?.startsWith("tv:") || +slug[2]<year)) return false;
  const title=normalize(slug[1]);
  if(media?.video)return seriesClip(row,title,src,page,year,file[1],media);
  // Require the source page's structured metadata for alternate filename formats.
  const escaped=file[1].includes("%20");
  const official=/\.official\.trailer$/i.test(file[1]);
  if(escaped||official){
    const type=row[12]?.startsWith("tv:")?"TVSeries":"Movie";
    if(!media || media.url!==page || media["@type"]!==type ||
       media.dateCreated!==String(year) || normalize(media.alternateName)!==title ||
       (escaped && !new RegExp(`%20${year}\\.(?:trailer|teaser)$`,"i").test(file[1])) ||
       (type==="Movie" && (row[14] || row[2]===1)))return false;
  }
  return title.length>=3 && names(row).has(title) &&
    new RegExp(`^${title}${year}(?:teaser|trailer)(?:1|720p|1080p)?$`).test(
      normalize(file[1].replace("%20"," ").replace(/\.official\.trailer$/i,".trailer")));
}
function importFiles(files) {
  const read = path=>JSON.parse(fs.readFileSync(path,"utf8"));
  const apple=read("previews.json"), direct=read("direct_previews.json"), index=read("preview-index.json");
  const rows=JSON.parse(fs.readFileSync("site/data-index.js","utf8").match(/window\.LIB_INDEX=(\[.*\]);/)[1]);
  const catalog=new Map(rows.map(row=>[row[12],row]));
  const claimed=new Map();
  for (const [id,[year,choices]] of Object.entries(index)) {
    for (const [,code] of choices) {
      const key=year+":"+code;
      if (!claimed.has(key)) claimed.set(key,new Set());
      if(catalog.has(id)) claimed.get(key).add(id);
    }
  }
  const limit=Number(process.env.TRAILER_BATCH || Infinity);
  const fresh=new Set();
  const zardPaused=fs.existsSync(".pause-zardfilm")||process.env.PAUSE_ZARDFILM==="1";
  for (const n of new Set(rows.map(r=>r[6]))) {
    const text=fs.readFileSync(`site/shards-${n}.js`,"utf8");
    const {start,recs}=JSON.parse(text.slice(text.indexOf("{"),text.lastIndexOf("}")+1));
    recs.forEach((rec,j)=>{
      if (!rec.preview && !rec.trailer) fresh.add(rows[start+j][12]);
    });
  }
  let added=0,mp4=0,rejected=0;
  for(const path of files) {
    const lines=fs.readFileSync(path,"utf8").split("\n");
    // A producer can still be writing the final line. Read it on the next import.
    lines.pop();
    for(const line of lines){
      if(added+mp4>=limit)break;
      const [id,src,page,year,media]=JSON.parse(line);
      if(zardPaused&&media?.publisher==="zardfilm")continue;
      const row=catalog.get(id);
      if(!src||!row||!fresh.has(id)||direct[id]||apple[id])continue;
      if(page){
        if(!directMatch(row,src,page,year,media)){rejected++;continue}
        if(!direct[id]){direct[id]={year,src,page};mp4++}
      }else if(!apple[id]){
        const entry=index[id];
        if(!exactPreview(row,entry)||entry[1].some(([,code])=>claimed.get(row[1]+":"+code).size>1)||
           !/^https:\/\/play-edge\.itunes\.apple\.com\/WebObjects\/MZPlayLocal\.woa\/hls\/(?:subscription\/)?playlist\.m3u8\?[^\s#]+$/.test(src)){
          rejected++;continue;
        }
        apple[id]=src;added++;
      }
    }
  }
  if(added+mp4<Number(process.env.TRAILER_MIN || 0)) {
    console.log(JSON.stringify({pending:added+mp4}));
    return;
  }
  if(added) fs.writeFileSync("previews.json",JSON.stringify(apple,null,2));
  if(mp4) fs.writeFileSync("direct_previews.json",JSON.stringify(direct,null,2)+"\n");
  console.log(JSON.stringify({added,mp4,rejected}));
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) importFiles(process.argv.slice(2));
