import {chromium} from "playwright-core";
import fs from "node:fs";
const home="https://donyayeserial-new1.top";
const pages=JSON.parse(fs.readFileSync("donya-scan/maps.json","utf8"));
const picks=[pages.find(p=>/%d9%81%db%8c%d9%84%d9%85-ebenezer-2026/.test(p.page)),pages.find(p=>p.type==="series"&&p.page.includes("/series/")),...pages.filter(p=>p.type==="movie").slice(10,13),...pages.filter(p=>p.type==="series").slice(10,12)].filter(Boolean);
const out={home:null,pages:[]};
let browser;
try{
  browser=await chromium.launch({channel:"chrome",headless:false,args:["--disable-blink-features=AutomationControlled"]});
  const context=await browser.newContext({viewport:{width:1365,height:768},locale:"fa-IR"});
  const tab=await context.newPage();
  await tab.addInitScript(()=>{Object.defineProperty(navigator,"webdriver",{get:()=>undefined})});
  let first;
  for(let n=1;n<=3;n++){
    try{first=await tab.goto(home+"/",{waitUntil:"domcontentloaded",timeout:45000});break}
    catch(e){if(n===3)throw e;await new Promise(r=>setTimeout(r,5000*n))}
  }
  for(let i=0;i<12;i++){
    await new Promise(r=>setTimeout(r,2500));
    const ready=await tab.evaluate(()=>document.title!=="Just a moment..."&&document.querySelectorAll("article.postItems h2 a").length>0);
    if(ready)break;
  }
  const homeInfo=await tab.evaluate(()=>({title:document.title,url:location.href,articles:document.querySelectorAll("article.postItems h2 a").length,length:document.documentElement.outerHTML.length,snippet:document.documentElement.outerHTML.slice(0,1200)}));
  out.home={status:first?.status(),...homeInfo};
  for(const item of picks){
    const nav=await tab.goto(item.page,{waitUntil:"domcontentloaded",timeout:45000});
    await new Promise(r=>setTimeout(r,2500));
    const result=await tab.evaluate(()=>{
      const raw=document.documentElement.outerHTML;
      const clip=s=>s.replace(/\s+/g," ").trim().slice(0,700);
      const tags=(re)=>{const a=[];const rx=new RegExp(re,"gi");let m;while((m=rx.exec(raw))&&a.length<12)a.push(clip(m[0]));return a};
      const urls=[...new Set((raw.match(/https?:\/\/[^"'\\\s<>)]+/g)||[]).filter(u=>/\.(?:mp4|m3u8|webm|mkv)|trailer|teaser|tizer|aparat|youtube|vimeo|embed/i.test(u)))].slice(0,30);
      const contexts=[];const crx=/(?:trailer|teaser|tizer|\u062a\u0631\u06cc\u0644\u0631|\u062a\u06cc\u0632\u0631)/gi;let m;while((m=crx.exec(raw))&&contexts.length<20)contexts.push(clip(raw.slice(Math.max(0,m.index-220),m.index+420)));
      const videos=tags("<video\\b[\\s\\S]{0,1600}?<\\/video>");
      const iframes=tags("<iframe\\b[^>]{0,1200}>");
      const sources=tags("<source\\b[^>]{0,700}>");
      const dataAttrs=[...new Set((raw.match(/data-(?:src|video|trailer|url|embed|iframe|player)=["'][^"']+["']/gi)||[]))].slice(0,30);
      const scripts=tags("<script\\b[^>]*>[\\s\\S]{0,2000}?<\\/script>").filter(x=>/trailer|teaser|aparat|youtube|\\.mp4|video/i.test(x)).slice(0,5);
      return {title:document.title,length:raw.length,urls,videos,iframes,sources,dataAttrs,contexts,scripts};
    });
    out.pages.push({page:item.page,type:item.type,status:nav?.status(),...result});
    if(!out.savedRaw){
      out.savedRaw=true;
      fs.writeFileSync("donya-scan/probe-page.html",await tab.content());
      const slug=decodeURIComponent(new URL(item.page).pathname.split("/").filter(Boolean).pop());
      const api=await tab.evaluate(async({home,slug})=>{
        const r=await fetch(home+"/wp-json/wp/v2/posts?slug="+encodeURIComponent(slug)+"&_fields=id,slug,link,title,content,excerpt,meta,yoast_head_json",{credentials:"include",signal:AbortSignal.timeout(30000)});
        return {status:r.status,text:(await r.text()).slice(0,500000)};
      },{home,slug});
      fs.writeFileSync("donya-scan/probe-api.json",JSON.stringify(api,null,2)+"\n");
    }
    console.log(item.page,nav?.status(),result.urls.length,result.videos.length,result.iframes.length);
  }
}catch(e){
  out.error=String(e.stack||e).slice(0,3000);
  console.log("probe error",out.error);
}finally{if(browser)await browser.close()}
fs.writeFileSync("donya-scan/probe.json",JSON.stringify(out,null,2)+"\n");
