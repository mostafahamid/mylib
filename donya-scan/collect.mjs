import {visit,read,lines,entry,write} from "./web.mjs";
import {classify,rows} from "./known.mjs";
import {setTimeout as delay} from "node:timers/promises";
const pages=read("maps.json");
const groups=Object.groupBy(pages,classify);
const doneSet=()=>new Set(lines("pages.ndjson").filter(p=>[200,404,410].includes(p.status)).map(p=>p.page));
const summary=(items)=>Object.fromEntries(Object.entries(Object.groupBy(items,p=>p.type)).map(([k,a])=>[k,a.length]));
console.log({catalog:rows.length,pages:pages.length,imdb:groups.imdb?.length,name:groups.name?.length,review:summary(groups.review),pending:pages.length-doneSet().size});
write("comparison.json",Object.fromEntries(Object.entries(groups).map(([k,a])=>[k,a.map(v=>v.page)])));
if(process.argv.includes("--plan")||doneSet().size>=pages.length)process.exit();

let stopped=false,errors=0,processed=0;
const stats={};
let budget=+(process.argv[2]||pages.length);
const started=Date.now();

for(let round=1;round<=80&&!stopped&&budget>0;round++){
  const done=doneSet();
  const pending=pages.filter(p=>!done.has(p.page));
  if(!pending.length)break;
  const movies=pending.filter(p=>p.type==="movie");
  const shows=pending.filter(p=>p.type==="series");
  const queue=[];
  let i=0,j=0;
  while(i<movies.length||j<shows.length){
    if(j<shows.length)queue.push(shows[j++]);
    for(let n=0;n<4&&i<movies.length;n++)queue.push(movies[i++]);
  }
  queue.splice(budget);
  let roundCount=0;
  console.log("round",round,"pending",queue.length,"done",done.size);
  try{
    await visit(async get=>{
      async function worker(){
        while(!stopped&&queue.length){
          const item=queue.shift();
          const {page,attempt=1}=item;
          try{
            const o=await get(page,true);
            if(o.paused){
              stopped=true;
              console.log("paused",o.status);
              break;
            }
            if(o.status>=500||!o.status){
              if(attempt<=4){await delay(2000*attempt);queue.push({...item,attempt:attempt+1});continue}
              errors++;stats.status5xx=(stats.status5xx||0)+1;
            }else{
              const reason=o.status!==200?String(o.status):o.reason||(!o.files.length?"no links":"listed");
              stats[reason]=(stats[reason]||0)+1;
            }
            entry("pages.ndjson",{page,...o});
            roundCount++;processed++;budget--;
            if(processed%10===0){const total=doneSet().size;console.log("progress",total+"/"+pages.length,"pending",pages.length-total,JSON.stringify(stats));}
          }catch(e){
            if(attempt<=4&&!stopped){
              await delay(2000*attempt);
              if(!stopped)queue.push({...item,attempt:attempt+1});
              if(attempt===1)console.log("retry",page.slice(-50),e.message.slice(0,80));
              continue;
            }
            errors++;stats.error=(stats.error||0)+1;
            entry("pages.ndjson",{page,status:0,error:e.message.slice(0,200),files:[]});
            roundCount++;processed++;budget--;
          }
        }
      }
      await Promise.all([worker(),worker(),worker()]);
    });
  }catch(e){
    console.log("visit error",String(e.message||e).slice(0,170));
  }
  console.log("round",round,"finished",roundCount,"queue left",queue.length);
  if(!queue.length&&!stopped){
    const d=doneSet();
    if(pages.every(p=>d.has(p.page)))break;
  }
  if(!stopped)await delay(5000);
}
console.log({stats,errors,stopped,remaining:pages.filter(p=>!doneSet().has(p.page)).length,processed,seconds:Math.round((Date.now()-started)/1000)});
process.exit(0);
