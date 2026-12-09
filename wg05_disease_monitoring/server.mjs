import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {DISEASES,REGIONS,START,END,MARK,parseCsv,validate,query} from './core.mjs';
export function loadFixture(){
  const data={incidence:parseCsv(readFileSync(new URL('./incidence.csv',import.meta.url),'utf8')),prevalence:parseCsv(readFileSync(new URL('./prevalence.csv',import.meta.url),'utf8'))};
  const errors=validate(data);
  if(errors.length)throw Error('invalid synthetic fixture: '+errors.slice(0,5).join('; '));
  return data;
}
export function createApp(data=loadFixture()){
  const page=readFileSync(new URL('./index.html',import.meta.url),'utf8');
  const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))};
  return createServer((req,res)=>{
    if(req.method!=='GET')return json(res,405,{error:'只读演示，仅允许 GET'});
    try{
      const url=new URL(req.url,'http://localhost');
      if(url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});return res.end(page)}
      if(url.pathname==='/api/dictionaries')return json(res,200,{diseases:DISEASES,regions:REGIONS,start:START,end:END,scope:MARK});
      if(url.pathname==='/api/monitoring'){
        const allowed=new Set(['disease','region','start','end','kind','page','pageSize']);
        const filter={};
        for(const [k,v] of url.searchParams){if(!allowed.has(k)||Object.hasOwn(filter,k))return json(res,400,{error:'无效或重复筛选参数'});filter[k]=['page','pageSize'].includes(k)?(/^\d+$/.test(v)?Number(v):NaN):v}
        return json(res,200,query(data,filter));
      }
      return json(res,404,{error:'not found'});
    }catch(e){return json(res,e instanceof RangeError?400:500,{error:e instanceof RangeError?'筛选条件无效':'查询失败'})}
  });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const port=Number(process.env.PORT||8080);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('invalid PORT');
  createApp().listen(port,'127.0.0.1',()=>console.log('仅本地 Mock 演示: http://127.0.0.1:'+port));
}
