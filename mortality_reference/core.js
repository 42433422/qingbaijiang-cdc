"use strict";
function buildCore(){
  const dictionary={"I21.9":{name:"急性心肌梗死，未特指",group:"循环系统疾病"},"I63.9":{name:"脑梗死，未特指",group:"循环系统疾病"},"C34.9":{name:"支气管和肺恶性肿瘤，未特指",group:"恶性肿瘤"},"J44.9":{name:"慢性阻塞性肺疾病，未特指",group:"呼吸系统疾病"},"E14.9":{name:"未特指糖尿病，不伴并发症",group:"内分泌及代谢疾病"},"R99":{name:"其他原因不明的死亡",group:"原因不明"}};
  const regions={"DEMO-A":"演示地区A","DEMO-B":"演示地区B"};
  function fail(message){throw new Error(message);}
  function integer(x,min,max){return Number.isSafeInteger(x)&&x>=min&&x<=max;}
  function record(row){
    if(!row||typeof row!=="object")fail("记录必须为对象");
    const {id,date,region,code}=row;
    if(typeof id!=="string"||!/^DEMO-[A-Z0-9-]{1,64}$/.test(id))fail("只接受 DEMO- 开头的虚构记录编号");
    if(typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date))fail("死亡日期格式无效");
    const dt=new Date(date+"T00:00:00Z");
    if(!Number.isFinite(dt.valueOf())||dt.toISOString().slice(0,10)!==date||!integer(dt.getUTCFullYear(),1900,2100))fail("死亡日期无效");
    if(!Object.hasOwn(regions,region))fail("地区无效");
    if(!Object.hasOwn(dictionary,code))fail("根本死因编码不在演示字典内");
    return {id,date,region,code};
  }
  function collect(state,rows){
    if(!Array.isArray(rows)||rows.length===0||rows.length>1000)fail("每批必须为1至1000条");
    const ids=new Set(state.deaths.map(r=>r.id)), accepted=[];
    for(const [i,row] of rows.entries()){
      try{const r=record(row);if(ids.has(r.id))fail("重复记录编号");ids.add(r.id);accepted.push(r);}
      catch(e){fail("第"+(i+1)+"条："+e.message);}
    }
    return {...state,deaths:[...state.deaths,...accepted]};
  }
  function setPopulation(state,row){
    if(!row||!Object.hasOwn(regions,row.region)||!integer(row.year,1900,2100)||!integer(row.population,1,1000000000)||typeof row.complete!=="boolean")fail("人口记录无效：需要地区、年份、正整数人口及完整报告标记");
    const r={region:row.region,year:row.year,population:row.population,complete:row.complete};
    return {...state,population:[...state.population.filter(x=>x.region!==r.region||x.year!==r.year),r]};
  }
  function filters(input){
    const from=Number(input.from),to=Number(input.to),region=input.region||"ALL";
    if(!integer(from,1900,2100)||!integer(to,from,2100)||to-from>30)fail("年份区间无效（最多31年）");
    if(region!=="ALL"&&!Object.hasOwn(regions,region))fail("地区无效");
    return {from,to,region};
  }
  function matching(state,f){return state.deaths.filter(r=>Number(r.date.slice(0,4))>=f.from&&Number(r.date.slice(0,4))<=f.to&&(f.region==="ALL"||r.region===f.region));}
  function denominator(state,f){
    const wanted=f.region==="ALL"?Object.keys(regions):[f.region],missing=[],incomplete=[];
    let population=0;
    for(let year=f.from;year<=f.to;year++)for(const region of wanted){
      const r=state.population.find(x=>x.year===year&&x.region===region);
      if(!r){missing.push({year,region});continue;}
      if(!r.complete)incomplete.push({year,region});
      population+=r.population;
    }
    return {population:missing.length===0?population:null,complete:missing.length===0&&incomplete.length===0,missing,incomplete};
  }
  const rate=(n,d)=>d.complete?n/d.population*100000:null;
  function stats(state,input){
    const f=filters(input), records=matching(state,f),den=denominator(state,f);
    const counts=new Map();
    for(const r of records){const g=dictionary[r.code].group;counts.set(g,(counts.get(g)||0)+1);}
    let previous=-1,rank=0;
    const groups=[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],"zh-CN")).map(([group,count],index)=>{
      if(count!==previous){rank=index+1;previous=count;}
      return {group,count,rank,percentage:count/records.length*100,rate:rate(count,den)};
    });
    const trend=[];
    for(let year=f.from;year<=f.to;year++){
      const q={...f,from:year,to:year},d=denominator(state,q),n=matching(state,q).length;
      trend.push({year,count:n,rate:rate(n,d),complete:d.complete});
    }
    return {filter:f,count:records.length,rate:rate(records.length,den),denominator:den,groups,trend};
  }
  function details(state,input){
    const f=filters(input),group=input.group||"",year=input.year?Number(input.year):null,offset=Number(input.offset||0),limit=Number(input.limit||50);
    if(group&&!Object.values(dictionary).some(x=>x.group===group))fail("分类无效");
    if(year!==null&&!integer(year,f.from,f.to))fail("下钻年份超出筛选范围");
    if(!integer(offset,0,100000000)||!integer(limit,1,100))fail("分页参数无效");
    const rows=matching(state,f).filter(r=>(!group||dictionary[r.code].group===group)&&(year===null||Number(r.date.slice(0,4))===year)).sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
    return {total:rows.length,offset,limit,rows:rows.slice(offset,offset+limit).map(r=>({...r,name:dictionary[r.code].name,group:dictionary[r.code].group}))};
  }
  function demo(){
    let state={deaths:[],population:[]};
    for(const year of [2024,2025])for(const region of Object.keys(regions))state=setPopulation(state,{region,year,population:region==="DEMO-A"?10000:20000,complete:true});
    const codes=["I21.9","I63.9","C34.9","J44.9","E14.9","R99"];
    return collect(state,Array.from({length:24},(_,i)=>({id:"DEMO-"+(i+1),date:(i<10?"2024":"2025")+"-0"+(i%8+1)+"-15",region:i%2?"DEMO-A":"DEMO-B",code:codes[i%codes.length]})));
  }
  return {dictionary,regions,record,collect,setPopulation,stats,details,demo};
}
module.exports=buildCore();
