import test from "node:test";
import assert from "node:assert/strict";
import {directMatch,verifiedStorePreview} from "../trailer_import.mjs";
import {publisherFile,publisherRedirect,probePublisher} from "../publisher_trailers.mjs";

const page="https://www.f2mland.top/series/blue-garden/";
const src="https://cdn123456.abrtech.top/yA3f/Series/Blue.Garden/Blue.Garden.S01.Official.Trailer.mp4";
const card=["باغ آبی Blue Garden",0,1];
card[12]="local:blue";
card[14]=12;
card[15]="Blue Garden";
const proof={id:card[12],publisher:"f2m",src,page,status:200,warning:false,imdb:["tt1234567"],
  canonical:"https://www.myf2ms.top/series/blue-garden/",matchedLinks:3,matchedPoster:true,
  heading:"Blue Garden 2022",sourceTitle:"دانلود سریال Blue Garden",label:"trailerModal",
  seconds:98,bytes:12_000_000};
test("an undated series must match the source, episode links, IMDb and trailer name",()=>{
  const valid=(data={},row=card)=>directMatch(row,data.src||src,page,row[1],{...proof,...data});
  assert.ok(valid());
  for(const change of [{matchedLinks:0},{status:403},{imdb:[]},{ref:"tt1122334"},{label:"watch"},
    {heading:"Blue Garden"},{heading:"Blue Garden 2 2022"},{heading:"New Blue Garden 2022"},
    {canonical:page.replace("blue","black")},{warning:true},{seconds:301},{seconds:NaN},{bytes:0},
    {src:src.replace("S01","S01E03")},{src:src.replace("S01","2020")},{src:src+"?expires=1"}]){
    assert.equal(valid(change),false,JSON.stringify(change));
  }
  assert.ok(!valid({},{...card,1:2021}));
  assert.ok(!valid({},{...card,15:"Blue Garden Adventure"}));
  assert.ok(!valid({},{...card,0:"Green Garden"}));
  assert.ok(!valid({},{...card,14:0,2:0}));
});
test("a Donya movie must have the specified IMDb ID and year on the public trailer page",()=>{
  const r=["Blue Garden 2022",2022,0];
  r[12]="imdb:tt1234567";r[15]="Blue Garden";
  const page="https://www.film2movie.asia/111/blue-garden-2022/";
  const src="https://cdn.ftk.pw/dl2/film/Blue.Garden.2022.720p.Trailer.Film2Movie_INFO.mp4";
  const data={...proof,id:r[12],page,canonical:page,src,publisher:"film2movie",anchor:true,
    matchedPoster:false,matchedLinks:0,ref:"tt1234567",label:"Trailer",heading:"دانلود فیلم Blue Garden 2022"};
  const valid=change=>directMatch(r,change?.src||src,page,2022,{...data,...change});
  assert.ok(valid());
  for(const change of [{anchor:false},{imdb:["tt3333333"],ref:"tt3333333"},{heading:"دانلود سریال Blue Garden 2022"},
    {src:src.replace(".Trailer","")},{src:src.replace("2022","2021")},{src:src.replace("Blue","Red")}]){
    assert.ok(!valid(change));
  }
  const cdn=src.replace("cdn.ftk.pw/dl2","dl2.ftk.pw");
  assert.equal(publisherRedirect(src,src,cdn),cdn);
  assert.equal(publisherRedirect(src,src,cdn.replace("dl2","dl5")),null);
});
test("only identical paths can move to the publisher's HTTPS media CDN",()=>{
  const cdn=src.replace("cdn123456.abrtech.top","video.pebblecdn.ir");
  assert.equal(publisherRedirect(src,src,cdn),cdn);
  for(const u of [cdn.replace("https:","http:"),cdn.replace(".ir/",".ir.fake/"),
    cdn.replace("Blue","Other"),cdn+"?x=1",cdn.replace("video.","user@video.")])
    assert.equal(publisherRedirect(src,src,u),null);
  for(const u of [src.replace("Blue","%2f"),src.replace("Blue","../private"),src+"#video",src.replace("Trailer","S01E02")])
    assert.equal(publisherFile(u),null);
});
test("the MP4 check validates the byte range, type and movie header after redirects",async()=>{
  const bytes=Buffer.alloc(2048);
  bytes.writeUInt32BE(24);bytes.write("ftyp",4);
  bytes.writeUInt32BE(900,24);bytes.write("moov",28);bytes.write("mvhd",36);
  bytes.writeUInt32BE(1000,52);bytes.writeUInt32BE(98000,56);
  const get=async(url,{Range})=>{
    assert.equal(Range,"bytes=0-2047");
    if(url===src)return new Response(null,{status:302,headers:{location:src.replace("cdn123456.abrtech.top","video.pebblecdn.ir")}});
    return new Response(bytes,{status:206,headers:{"Content-Type":"video/mp4","Content-Range":"bytes 0-2047/12000000","Content-Length":"2048"}});
  };
  assert.deepEqual(await probePublisher(src,get),{seconds:98,bytes:12_000_000});
  bytes.write("html",4);
  assert.equal(await probePublisher(src,get),null);
  await assert.rejects(probePublisher(src,async()=>new Response("not a file",{status:200})),/HTTP 200/);
  await assert.rejects(probePublisher(src,async()=>new Response(bytes,{status:206})),/range/);
});
test("an Apple storefront must match the printed title, type, year, region and short duration",()=>{
  const r=["باغ آبی Blue Garden 2022",2022,0];
  r[12]="movie:68";r[15]="Blue Garden";
  const result={id:r[12],name:"Blue Garden",year:2022,cc:"us",path:"movie/blue-garden",
    status:"ok",seconds:99,code:"a123456789bcdef",
    src:"https://play-edge.itunes.apple.com/WebObjects/MZPlayLocal.woa/hls/playlist.m3u8?cc=US&a=1234&id=5678&l=en-US&aec=HD"};
  assert.ok(verifiedStorePreview(r,result));
  assert.ok(!verifiedStorePreview({...r,0:"Other Movie 2022"},result));
  for(const patch of [{name:"Blue Garden II"},{status:"error"},{cc:"ca"},{path:"show/blue-garden"},
    {path:"movie/blue%2fgarden"},{seconds:900},{year:2023},{src:result.src+"&id=5"},{code:"bad"}])
    assert.ok(!verifiedStorePreview(r,{...result,...patch}));
});
