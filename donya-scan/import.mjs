import fs from "node:fs";
import {read,lines,write,file} from "./web.mjs";
import {metadata} from "./metadata.mjs";
import {match,records} from "./baseline.mjs";
import {selectFiles} from "../donya_catalog.mjs";

const maps=read("maps.json");
const latest=new Map();
for(const p of lines("pages.ndjson")){
  const prev=latest.get(p.page);
  if(!prev||p.status===200||prev.status!==200)latest.set(p.page,p);
}
const entries=[],report={pages:maps.length,pagesSeen:latest.size,status:{},reject:{},matchedEntries:0,newEntries:0,selectedFiles:0,matchedMissing:0,matchedNoMissing:0,newNoFiles:0,newNoPoster:0,newDuplicate:0,rejectExamples:{},ambiguous:[],newMissingPoster:[]};
const bump=(obj,k)=>obj[k]=(obj[k]||0)+1;
const addReject=(reason,item)=>{bump(report.reject,reason);if(!report.rejectExamples[reason])report.rejectExamples[reason]=[];if(report.rejectExamples[reason].length<12)report.rejectExamples[reason].push(item);};
const allowedPoster=/^https:\/\/donyayeserial-new1\.top\/wp-content\/uploads\/\d{4}\/\d{2}\/[\w.-]+\.(?:webp|jpg|jpeg|png)$/i;
for(const map of maps){
  const p=latest.get(map.page);
  if(!p){bump(report.status,"missing");continue}
  if(p.status!==200){bump(report.status,String(p.status));continue}
  if(!p.title){bump(report.status,"notitle");continue}
  bump(report.status,"200");
  const info=metadata(map,p);
  if(info.why){addReject(info.why,{page:p.page,title:p.title});continue}
  const ref=match(info);
  if(ref.why){
    bump(report.reject,ref.why);
    const item={page:p.page,title:info.title,type:info.type,year:info.year,fa:info.fa,imdb:info.imdb,why:ref.why,targets:ref.detail||[]};
    if(!report.rejectExamples[ref.why])report.rejectExamples[ref.why]=[];
    if(report.rejectExamples[ref.why].length<12)report.rejectExamples[ref.why].push(item);
    report.ambiguous.push(item);
    continue;
  }
  if(ref.via==="new"){
    if(!info.poster||!allowedPoster.test(info.poster)){report.newNoPoster++;report.newMissingPoster.push({page:p.page,title:info.title,poster:info.poster||null});continue}
    const files=selectFiles({...info,files:p.files,checked:[]});
    if(!files.length){report.newNoFiles++;continue}
    const urls=files.map(f=>f.url);
    entries.push({type:info.type,title:info.title,fa:info.fa,year:info.year,imdb:info.imdb,poster:info.poster,g:info.g,oc:info.oc,summary:info.summary,files:urls,checked:[]});
    report.newEntries++;
    report.selectedFiles+=urls.length;
  }else{
    const rec=records.get(ref.target);
    const files=selectFiles({...info,files:p.files,checked:[]},rec);
    if(!files.length){report.matchedNoMissing++;continue}
    const urls=files.map(f=>f.url);
    entries.push({target:ref.target,type:info.type,title:info.title,fa:info.fa,year:info.year,imdb:info.imdb,files:urls,checked:[]});
    report.matchedEntries++;
    report.matchedMissing++;
    report.selectedFiles+=urls.length;
  }
}
// A source can assign several IMDb IDs to a single catalog card (remakes,
// sequels, translated titles). Do not let import order decide which one wins.
const withheld=new Set();
for(const [target,group] of Object.entries(Object.groupBy(entries.filter(x=>x.target),x=>x.target))){
  if(group.length<2)continue;
  const reviewed={
    "movie:215":"tt0432348", "movie:15384":"tt1326972", "movie:18239":"tt1259571",
    "movie:31061":"tt1373215", "movie:393":"tt0378194", "movie:9273":"tt0112281",
    "movie:1220915":"tt32969478", "movie:693113":"tt11656220", "movie:509635":"tt10192566"
  }[target];
  for(const entry of group){
    if(entry.imdb===reviewed)continue;
    withheld.add(entry);
    report.ambiguous.push({target,title:entry.title,year:entry.year,imdb:entry.imdb,why:"shared target"});
    bump(report.reject,"shared target");
    report.matchedEntries--;
    report.matchedMissing--;
    report.selectedFiles-=entry.files.length;
  }
}
for(let i=entries.length-1;i>=0;i--)if(withheld.has(entries[i]))entries.splice(i,1);
entries.sort((a,b)=>(a.target||"").localeCompare(b.target||"")||b.year-a.year||a.title.localeCompare(b.title));
fs.writeFileSync(file("../donya_links.json"),JSON.stringify(entries,null,0)+"\n");
write("import-report.json",{...report,entries:entries.length,matchedFiles:entries.filter(e=>e.target).reduce((n,e)=>n+e.files.length,0),newFiles:entries.filter(e=>!e.target).reduce((n,e)=>n+e.files.length,0)});
console.log(JSON.stringify({...report,rejectExamples:undefined,ambiguous:report.ambiguous.slice(0,3),newMissingPoster:undefined,entries:entries.length},null,1));
