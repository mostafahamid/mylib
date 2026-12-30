import {chromium} from "playwright-core";
import {setTimeout as delay} from "node:timers/promises";
import fs from "node:fs";
import {fileURLToPath} from "node:url";
export const home="https://donyayeserial-new1.top";
export const file=name=>fileURLToPath(new URL(name,import.meta.url));
export const read=name=>JSON.parse(fs.readFileSync(file(name),"utf8"));
export const write=(name,value)=>fs.writeFileSync(file(name),JSON.stringify(value));
export const lines=name=>fs.existsSync(file(name))?fs.readFileSync(file(name),"utf8").split("\n").filter(Boolean).map(s=>JSON.parse(s)):[];
export const entry=(name,row)=>fs.appendFileSync(file(name),JSON.stringify(row)+"\n");
export function slugOf(page) {
  if(typeof page!=="string"||!page.startsWith(home+"/"))return "";
  const raw=/^\/(?:series\/)?([\w%\p{L}\p{N}\p{M}\u200c_-]+)\/$/u.exec(page.slice(home.length))?.[1];
  if(!raw||/^(?:series|page|tag|category|news|feed)$/i.test(raw))return "";
  try{
    const slug=decodeURIComponent(raw);
    return /^[\p{L}\p{N}\p{M}\u200c_-]+$/u.test(slug)?slug:"";
  }catch{return ""}
}
export async function visit(run){
  const browser=await chromium.launch({channel:"chrome",headless:process.env.DONYA_HEADLESS!=="0",ignoreDefaultArgs:["--enable-automation"],args:["--disable-blink-features=AutomationControlled"]});
  try{
    const tab=await browser.newPage({acceptDownloads:false});
    let first;
    for(let n=1;n<=3;n++){
      try{
        first=await tab.goto(home+"/",{waitUntil:"domcontentloaded",timeout:45000});
        break;
      }catch(e){
        if(n===3)throw e;
        console.log("home retry",n,String(e.message||e).slice(0,90));
        await delay(5000*n);
      }
    }
    try{
      await tab.waitForSelector("article.postItems h2 a",{timeout:[403,429].includes(first.status())?60000:30000,state:"attached"});
    }catch(e){
      let title="";try{title=await tab.title()}catch{}
      if([403,429].includes(first.status()))throw Error("Access denied "+first.status()+" title="+title.slice(0,80));
      throw e;
    }
    if(tab.url()!==home+"/")throw Error("Unexpected home");
    let next=0,stopped=false;
    async function get(url,detail=false) {
      if(!url.startsWith(home+"/"))throw Error("Off site");
      const start=Math.max(Date.now(),next);
      next=start+850;
      if(start>Date.now())await delay(start-Date.now());
      if(stopped)throw Error("paused");
      const response=await tab.evaluate(async ({url,detail})=>{
        const r=await fetch(url,{signal:AbortSignal.timeout(24000),redirect:"manual"});
        const status=r.status;
        if(status!==200||r.headers.has("retry-after"))return {status,paused:[401,403,418,429,451].includes(status)||r.headers.has("retry-after")};
        const s=await r.text();
        if(!detail)return {status,text:s};
        const template=document.createElement("template");
        template.innerHTML=s;
        const doc=template.content;
        const root=doc.querySelector("main");
        if(!root?.querySelector("h1"))return {status,reason:"missing title"};
        const val=n=>n?.textContent?.trim().replace(/\s+/g," ")||"";
        const tags=part=>[...root.querySelectorAll(`a[rel="tag"][href*="/${part}/"]`)].map(val);
        const files=[...root.querySelectorAll("#content-downloads a.download-link-btn[href]")].map(e=>e.getAttribute("href"))
          .filter(u=>/^https:\/\/[^/?#@\s]+\/[^?#\s]+$/i.test(u));
        return {status,title:val(root.querySelector("h1")),canonical:doc.querySelector("link[rel=canonical]")?.getAttribute("href"),
          image:doc.querySelector("meta[property='og:image']")?.getAttribute("content"),
          imdb:root.querySelector('a[href*="imdb.com/title/"]')?.getAttribute("href")?.match(/\/title\/(tt\d{7,10})\b/)?.[1],
          years:tags("release"),seriesYears:tags("release-series"),
          genres:[...tags("genre-series"),...tags("genre-movies")],
          summary:val(root.querySelector(".-plot p")).slice(0,240),
          countries:[...tags("country"),...tags("country-series")],languages:tags("language"),
          files:[...new Set(files)]};
      },{url,detail});
      if(response.paused)stopped=true;
      return response;
    }
    return await run(get);
  }finally{await browser.close()}
}
