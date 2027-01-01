import {editionKey,parseFile,nameKey,resolution} from "./donya_catalog.mjs";

export function reelEdition(url){
  if(!/^https:\/\/[a-z0-9-]+\.abrtech\.top\/.+Film2Media\.(mkv|mp4)(\?v=\d+)?$/i.test(url))return;
  const file=url.split("?")[0].split("/").pop();
  const ep=file.match(/^(.+?)[._ -]S(\d+)E(\d+)[._ -]/i);
  const movie=file.match(/^(.+?)[._ -]((?:19|20)\d{2})[._ -]/);
  const dub=/dubbed|\bdub\b/i.test(file);
  const sub=dub?"":/hardsub/i.test(file)?"hard":/farsi[._ -]sub|softsub/i.test(file)?"soft":"";
  const q=resolution(file);
  if(!q||(!ep&&!movie)||(!dub&&!sub)||/sample|trailer|teaser|hdcam/i.test(file))return;
  const season=ep?+ep[2]:0,episode=ep?+ep[3]:0;
  if(ep&&(!season||!episode||/S\d+E\d+[-. ]E\d+/i.test(file)))return;
  return {key:editionKey(q,dub,sub,season,episode),dub,sub,q:q+(/x265|hevc/i.test(file)?" x265":""),
    name:nameKey((ep||movie)[1]),year:ep?0:+movie[2]};
}

// Retain the original source dumps for rebuilds. Only replace a published
// edition when the exact URL was checked and belongs to Film2Media.
export function applyReelSwaps(rows,plan,zard,sources,serialize){
  const wanted=new Set(plan.flatMap(x=>[x.url,x.old]));
  const collect=pages=>{
    const result=new Set();
    for(const page of pages)for(const d of page.downloads||[]){
      const u=d?.url||d;
      if(wanted.has(u))result.add(u);
    }
    return result;
  };
  const old=collect(zard),film=collect(sources),approved=new Map();
  for(const x of plan){
    const f=reelEdition(x.url);
    if(!f||f.key!==x.key||!old.has(x.old)||film.has(x.old)||!film.has(x.url)||
       /film2media|abrtech\.top/i.test(x.old)||!Number.isFinite(Date.parse(x.checked))||
       !Number.isSafeInteger(x.bytes)||x.bytes<1000000)continue;
    approved.set(x.old,{...x,f});
  }
  const done=new Set();
  for(const r of rows){
    const c=r.cur;
    function match(u,q,sub,dub,s=0,e=0){
      const x=approved.get(u);
      if(!x||x.id!==r.id||x.key!==editionKey(q,dub,sub,s,e))return;
      done.add(u);
      return x;
    }
    if(c.episodic){
      for(const [s,eps] of c.seasons)for(const [e,ls] of eps){
        const seen=new Set(ls.map(l=>l[0]));
        for(let i=ls.length-1;i>=0;i--){
          const [u,q,sub,dub]=ls[i],x=match(u,q,sub,dub,s,e);
          if(!x)continue;
          if(seen.has(x.url))ls.splice(i,1);
          else ls[i]=[x.url,x.f.q,x.f.sub,+x.f.dub];
          seen.add(x.url);
        }
      }
    }else{
      const all=[...c.main,...c.dub,c.alt].filter(Boolean);
      if(!all.some(l=>approved.has(l.u)))continue;
      const known=new Map(all.map(l=>[l.u,l]));
      const convert=l=>{
        const [u,q,sub]=serialize(l);
        const x=match(u,q,sub,c.dub.includes(l));
        if(!x)return l;
        if(!known.has(x.url))known.set(x.url,{u:x.url,q:x.f.q,sub:x.f.sub,l:x.f.sub,d:+x.f.dub,s:3});
        return known.get(x.url);
      };
      const main=[...new Set(c.main.map(convert))],dub=[...new Set(c.dub.map(convert))];
      const alt=c.alt&&convert(c.alt);
      c.main=main;c.dub=dub;c.alt=main.includes(alt)||dub.includes(alt)?null:alt;
    }
  }
  return done.size;
}

function append(r,f,verified){
  const c=r.cur;
  const q=f.quality+(verified?"":" · دریافت فایل تأیید نشد");
  const link={u:f.url,q,l:f.sub,d:+!!f.dub,sub:f.sub,downloadOnly:!verified};
  if(f.episode){
    if(!c.episodic&&(c.main.length||c.dub.length||c.alt))return false;
    c.episodic=true;
    c.seasons??=[];
    let season=c.seasons.find(x=>x[0]===f.season);
    if(!season)c.seasons.push(season=[f.season,[]]);
    let ep=season[1].find(x=>x[0]===f.episode);
    if(!ep)season[1].push(ep=[f.episode,[]]);
    if(ep[1].some(l=>l[0]===link.u))return false;
    ep[1].push([link.u,q,f.sub,link.d,...(verified?[]:["download"])]);
    c.seasons.sort((a,b)=>Number(!a[0])-Number(!b[0])||a[0]-b[0]);
    season[1].sort((a,b)=>a[0]-b[0]);
  }else{
    if(c.episodic||[...c.main,...c.dub,c.alt].some(l=>l?.u===link.u))return false;
    (f.dub?c.dub:c.main).push(link);
  }
  r.links.push(link);
  return true;
}

export function addReel(rows,updates,serialize){
  const ids=new Map(rows.map(r=>[r.id,r]));
  let count=0;
  for(const x of updates){
    const id=x.target||"imdb:"+x.imdb;
    let r=ids.get(id);
    if(!r){
      if(x.target||!/^tt\d{7,10}$/.test(x.imdb)||!x.image||!x.year)continue;
      if(rows.some(a=>(a.y||a.tm?.y)===x.year&&a.type===x.type&&
         nameKey(a.t.replace(/\s+\d{4}$/,""))===nameKey(x.title)))continue;
      r={id,type:x.type,t:`${x.title} ${x.year}`,tfa:x.title_fa,y:x.year,post:x.image,
         reelTitle:x.title,links:[],cur:{main:[],dub:[],seasons:[],episodic:false}};
    }
    for(const d of x.downloads){
      if(!/^https:\/\/[a-z0-9-]+\.abrtech\.top\/.+Film2Media\.(mkv|mp4)(\?v=\d+)?$/i.test(d.url))continue;
      const ep=d.url.match(/S(\d+)E(\d+)/i);
      if(x.type==="series"?(!ep||+ep[1]!==d.season||+ep[2]!==d.episode):!!ep)continue;
      if(ep&&!r.cur.episodic){
        const c=r.cur,loose=new Map();
        for(const l of [...c.main,...c.dub,c.alt].filter(Boolean)){
          const tuple=serialize(l);
          if(c.dub.includes(l))tuple[3]=1;
          loose.set(l.u,tuple);
        }
        c.seasons=loose.size?[[0,[[0,[...loose.values()]]]]]:[];
        c.episodic=true;
      }
      const sub=d.dub?"":/hardsub/i.test(d.url)?"hard":"soft";
      if(append(r,{...d,sub},d.checked===true))count++;
    }
    if(!r.cur.episodic&&!r.cur.main.length&&r.cur.dub.length)r.cur.main.push(r.cur.dub[0]);
    if(!ids.has(id)&&r.links.length){ids.set(id,r);rows.push(r)}
  }
  return count;
}

// Apply the reviewed substitutions after curation, so a shorter URL can't
// displace a Film2Media link during quality selection.
export function updateZard(rows,plan,zard,protectedSources,serialize){
  const urls=pages=>new Set(pages.flatMap(p=>(p.downloads||[]).map(d=>(d?.url||d)?.split("?")[0])));
  const old=urls(zard),keep=urls(protectedSources);
  const replacements=new Map();
  for(const item of plan){
    const bare=item.old.split("?")[0];
    const f=parseFile(item.url,item);
    if(!old.has(bare)||keep.has(bare)||/film2media|f2mreel|f2mland/i.test(bare)||
       !f||item.key!==f.key)continue;
    replacements.set(item.old,{...item,f});
  }
  let count=0,pending=0;
  for(const r of rows){
    const c=r.cur;
    const alternatives=new Map();
    function swap(link,dub,s=0,e=0){
      const tuple=Array.isArray(link);
      const [u,q,sub]=tuple?link:serialize(link);
      const item=replacements.get(u);
      if(!item||item.id!==r.id||item.year!==(r.y||r.tm?.y)||
         item.key!==editionKey(q,dub,sub,s,e))return;
      const f=item.f;
      if(!(item.ok===true&&item.checked&&item.bytes>1000000)){
        alternatives.set(f.url,f);
        return;
      }
      if(tuple)link.splice(0,link.length,f.url,f.quality,f.sub,+f.dub);
      else Object.assign(link,{u:f.url,q:f.quality,sub:f.sub,d:+f.dub,l:f.sub,h:0,downloadOnly:false});
      count++;
    }
    if(c.episodic){
      for(const [s,eps] of c.seasons)for(const [e,ls] of eps)for(const l of ls)swap(l,l[3],s,e);
    }else{
      for(const l of new Set([...c.main,...c.dub,c.alt].filter(Boolean)))swap(l,c.dub.includes(l));
    }
    for(const f of alternatives.values())if(append(r,f,false))pending++;
  }
  return {count,pending};
}
