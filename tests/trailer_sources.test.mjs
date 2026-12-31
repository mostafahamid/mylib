import test from "node:test";
import assert from "node:assert/strict";
import {directMatch} from "../trailer_import.mjs";
import {inspectMp4,pageTitle,trailerMetadata,trailerRedirect} from "../trailer_sources.mjs";

const row=["Blue Garden 2021",2021,0];
row[12]="movie:111";
row[15]="Blue Garden";
const page="https://www.uptvs.com/contents/blue-garden-2021.html";
const src="https://trailer.uptv.ir/trailer/Blue%20Garden-Trailer.mp4";
const clip={seconds:121,bytes:2_000_000};
const ld=o=>`<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const movie={"@type":"Movie",url:page,alternateName:"Blue Garden",dateCreated:"2021",
  sameAs:"https://www.imdb.com/title/tt1234567/",trailer:{"@type":"VideoObject",contentUrl:src}};

test("UPTV requires a matching title, page, type, year and playable trailer",()=>{
  const html=ld(movie)+`<video><source src="${src}" type="video/mp4"></video>`;
  const proof=trailerMetadata("uptv",page,html);
  const match=extra=>directMatch(row,src,page,2021,{...proof,...clip,...extra});
  assert.ok(match());
  assert.ok(directMatch({...row,12:"imdb:tt1234567"},src,page,2021,{...proof,...clip}));
  assert.ok(!directMatch({...row,12:"imdb:tt7654321"},src,page,2021,{...proof,...clip}));
  for(const extra of [{kind:"TVSeason"},{name:"Other"},{year:2020},{seconds:2500},{bytes:0},{imdb:"bad"}])
    assert.ok(!match(extra));
  assert.ok(!directMatch(row,src,page,2021,proof));
  assert.ok(!trailerMetadata("uptv",page,html.replace("<source","<a")));
  assert.ok(!trailerMetadata("uptv",page,html.replace("Blue%20Garden","Other")));
  assert.ok(!pageTitle("uptv",page.replace("blue","blue%2Fgreen")));
  assert.ok(!pageTitle("uptv",page+"?redirect=1"));
  const cdn="https://sr2-3.pishtazmovie.ir/a/uptv/dl1/trailer/Blue%20Garden-Trailer.mp4";
  assert.equal(trailerRedirect("uptv",src,cdn),cdn);
  for(const bad of [cdn.replace("https:","http:"),cdn.replace(".ir/",".ir.invalid/"),cdn.replace("Blue","Red")])
    assert.equal(trailerRedirect("uptv",src,bad),null);
});

test("UPTV filename variants need exact title and structured trailer evidence",()=>{
  const proof=trailerMetadata("uptv",page,ld(movie)+`<video src="${src}"></video>`);
  const check=(name,embedded=true)=>{
    const url=`https://trailer.uptv.ir/trailer/${name}.mp4`;
    return directMatch(row,url,page,2021,{...proof,...clip,embedded,src:url});
  };
  assert.ok(check("Blue%20Garden%202021"));
  assert.ok(check("Blue-Garden%20-%20Blue-Garden%20Official%20Trailer"));
  assert.ok(!check("Blue%20Garden%202021",false));
  assert.ok(!check("Blue-Garden-2020"));
  assert.ok(!check("Blue-Garden-S01E01-2021"));
  assert.ok(!check("Blue-Garden%20-%20Blue-Sky%20Official%20Trailer"));
});

test("Filmr requires agreement between IMDb, VideoObject, Open Graph and the player",()=>{
  const url="https://filmr.ir/blue-garden-2021-movie/";
  const file="https://load.filespacer.ir/trailer/tt1234567.mp4";
  const html=ld({"@type":"VideoObject",name:"دانلود فیلم 2021 Blue Garden &bull; فیلمر",contentUrl:file})+
    `<meta property="og:video" content="${file}"><a href="${movie.sameAs}"></a><video data-src="${file}"></video>`;
  const proof=trailerMetadata("filmr",url,html);
  const match=extra=>directMatch(row,file,url,2021,{...proof,...clip,...extra});
  assert.ok(match());
  assert.ok(!match({imdb:"tt7654321"}));
  assert.ok(!match({embedded:false}));
  assert.ok(!trailerMetadata("filmr",url,html.replace("og:video","og:image")));
  assert.ok(!trailerMetadata("filmr",url,html.replace("2021","2023")));
});

test("MP4 header probe reads the duration at either end and rejects episodes",async()=>{
  const size=2_000_000;
  const inspect=(seconds,tail=false,brand="ftyp")=>{
    const header=Buffer.alloc(2048), end=Buffer.alloc(2048);
    header.writeUInt32BE(24);header.write(brand,4);
    if(tail){header.writeUInt32BE(size-24-2048,24);header.write("mdat",28)}
    const moov=tail?end:header.subarray(24);
    moov.writeUInt32BE(1500);moov.write("moov",4);moov.write("mvhd",12);
    moov.writeUInt32BE(1000,28);moov.writeUInt32BE(seconds*1000,32);
    return inspectMp4(async from=>({buf:from===0?header:end,size}));
  };
  assert.deepEqual(await inspect(121),clip);
  assert.deepEqual(await inspect(121,true),clip);
  assert.equal(await inspect(2300),null);
  assert.equal(await inspect(120,false,"html"),null);
});

test("alternative Doostihaa filenames still require source metadata",()=>{
  const post="https://www.doostihaa.com/post/1400/01/02/blue-garden-2021.html";
  const data={...movie,url:post};
  for(const filename of ["Blue.Garden%202021.Trailer","Blue.Garden.2021.Official.Trailer"]){
    const file="https://dl.irdanlod.top/Teaser/"+filename+".mp4";
    assert.ok(directMatch(row,file,post,2021,data));
    assert.ok(!directMatch(row,file,post,2021));
    assert.ok(!directMatch(row,file,post,2021,{...data,dateCreated:"2020"}));
    assert.ok(!directMatch(row,file.replace("Trailer","S01E01"),post,2021,data));
  }
  const series=row.slice();series[12]="tv:222";
  const videoPage="https://www.doostihaa.com/video/blue-garden-2021/";
  const file="https://dl.irdanlod.top/Teaser/Blue.Garden.TV.Series.Trailer.mp4";
  const proof={...data,"@type":"TVSeries",seconds:79,subjectOf:{url:videoPage},
    video:{"@type":"VideoObject",url:videoPage,name:"Blue Garden 2021",contentUrl:file}};
  assert.ok(directMatch(series,file,post,2021,proof));
  assert.ok(!directMatch(series,file,post,2021,{...proof,seconds:1440}));
  assert.ok(!directMatch(series,file,post,2021,{...proof,video:{...proof.video,contentUrl:file+"?episode"}}));
});
