"use strict";
const http=require("node:http"),fs=require("node:fs"),path=require("node:path"),core=require("./core");
const file=path.join(__dirname,".demo-state.json"),page=fs.readFileSync(path.join(__dirname,"index.html"));
function load(){return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):core.demo();}
function save(state){const tmp=file+".tmp";fs.writeFileSync(tmp,JSON.stringify(state),{mode:0o600});fs.renameSync(tmp,file);}
function json(res,status,body){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(body));}
async function body(req){if(!/^application\/json(?:;|$)/i.test(req.headers["content-type"]||""))throw new Error("要求 application/json");let n=0,parts=[];for await(const chunk of req){n+=chunk.length;if(n>256*1024)throw new Error("请求过大");parts.push(chunk);}return JSON.parse(Buffer.concat(parts).toString("utf8"));}
const port=Number(process.env.PORT||8787);
const server=http.createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,"http://127.0.0.1:"+port),q=Object.fromEntries(u.searchParams);
    if(req.headers.origin&&req.headers.origin!=="http://127.0.0.1:"+port&&req.headers.origin!=="http://localhost:"+port)return json(res,403,{error:"仅允许本地演示来源"});
    if(req.method==="GET"&&u.pathname==="/"){res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});return res.end(page);}
    if(req.method==="GET"&&u.pathname==="/api/meta")return json(res,200,{regions:core.regions,dictionary:core.dictionary,demoOnly:true});
    if(req.method==="GET"&&u.pathname==="/api/stats")return json(res,200,core.stats(load(),q));
    if(req.method==="GET"&&u.pathname==="/api/details")return json(res,200,core.details(load(),q));
    if(req.method==="POST"&&u.pathname==="/api/collect"){const rows=await body(req);save(core.collect(load(),rows));return json(res,201,{accepted:rows.length});}
    if(req.method==="POST"&&u.pathname==="/api/population"){const row=await body(req);save(core.setPopulation(load(),row));return json(res,200,{saved:true});}
    return json(res,404,{error:"未找到接口"});
  }catch(e){return json(res,400,{error:String(e.message||e)});}
});
server.listen(port,"127.0.0.1",()=>console.log("仅限合成演示数据：http://127.0.0.1:"+port));
