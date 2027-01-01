import {chromium} from "playwright-core";
import fs from "node:fs";
const home="https://donyayeserial-new1.top";
const pages=JSON.parse(fs.readFileSync("donya-scan/maps.json","utf8"));
const picks=[pages.find(p=>/%d9%81%db%8c%d9%84%d9%85-ebenezer-2026/.test(p.page)),pages.find(p=>p.type==="series"&&p.page.includes("/series/")),...pages.filter(p=>p.type==="movie").slice(10,13),...pages.filter(p=>p.type==="series").slice(10,12)].filter(Boolean);
const browser=await chromium.launch({channel:"chrome",headless:true});
const out=[];
try{
  const tab=await browser.newPage({acceptDownloads:false});
  let first;
  for(let n=1;n<=3;n++){
    try{first=await tab.goto(home+"/",{waitUntil:"domcontentloaded",timeout:45000});break}
    catch(e){if(n===3)throw e;await new Promise(r=>setTimeout(r,5000*n))}
  }
  console.log("home",first.status(),tab.url());
  await tab.waitForSelector("article.postItems h2 a",{timeout:30000,state:"attached"});
  await new Promise(r=>setTimeout(r,3000));
  for(const item of picks){
    const result=await tab.evaluate(async url=>{
      const r=await fetch(url,{signal:AbortSignal.timeout(30000),redirect:"manual",credentials:"include"});
      const status=r.status;
      const raw=status===200?await r.text():"";
      const clip=s=>s.replace(/\s+/g," ").trim().slice(0,700);
      const tags=(re)=>{const a=[];const rx=new RegExp(re,"gi");let m;while((m=rx.exec(raw))&&a.length<12)a.push(clip(m[0]));return a};
      const urls=[...new Set((raw.match(/https?:\/\/[^"'\\\s<>)]+/g)||[]).filter(u=>/\.(?:mp4|m3u8|webm|mkv)|trailer|teaser|tizer|aparat|youtube|vimeo|embed/i.test(u)))].slice(0,30);
      const contexts=[];const crx=/(?:trailer|teaser|tizer|\u062a\u0631\u06cc\u0644\u0631|\u062a\u06cc\u0632\u0631)/gi;let m;while((m=crx.exec(raw))&&contexts.length<20)contexts.push(clip(raw.slice(Math.max(0,m.index-220),m.index+420)));
      const videos=tags("<video\\b[\\s\\S]{0,1600}?<\\/video>");
      const iframes=tags("<iframe\\b[^>]{0,1200}>");
      const sources=tags("<source\\b[^>]{0,700}>");
      const dataAttrs=[...new Set((raw.match(/data-(?:src|video|trailer|url|embed|iframe|player)=["'][^"']+["']/gi)||[]))].slice(0,30);
      const scripts=tags("<script\\b[^>]*>[\\s\\S]{0,2000}?<\\/script>").filter(x=>/trailer|teaser|aparat|youtube|\\.mp4|video/i.test(x)).slice(0,5);
      return {status,length:raw.length,title:(raw.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]||"").replace(/<[^>]+>/g," ").slice(0,160),urls,videos,iframes,sources,dataAttrs,contexts,scripts};
    },item.page);
    out.push({page:item.page,type:item.type,...result});
    console.log(item.page,result.status,result.urls.length,result.videos.length,result.iframes.length);
  }
}finally{await browser.close()}
fs.writeFileSync("donya-scan/probe.json",JSON.stringify(out,null,2)+"\n");
