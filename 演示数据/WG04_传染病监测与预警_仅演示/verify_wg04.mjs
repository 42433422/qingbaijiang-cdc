// WG04 offline demo validation; no network, database or production access.
import {readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
function validate(files,manifest){
 const expect=[3000,2600,2600,300,50,300,3000,300,300,120,300,100,100,30];
 const ids=expect.map((_,i)=>"04-"+String(i+1).padStart(2,"0"));
 const errors=[];let total=0;const tables={},maps={},all=new Set();const counts={};
 function chk(ok,msg){if(!ok&&errors.length<100)errors.push(msg)}
 function parse(text){
   if(typeof text!=="string")throw Error("missing file");
   return text.replace(/^\uFEFF/,"").replace(/\r?\n$/,"").split(/\r?\n/).map(line=>{
     if(!/^"(?:[^"]|"")*"(?:,"(?:[^"]|"")*")*$/.test(line))throw Error("invalid quoted CSV row");
     return [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(m=>m[1].replace(/""/g,'"'));
   });
 }
 function date(x){return /^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x}
 function num(x){return /^\d+$/.test(x)&&Number.isSafeInteger(Number(x))}
 chk(manifest.条目.length===14,"manifest table count");
 chk(manifest.目标总数===13100&&manifest.离线生成总数===13100,"manifest total");
 for(let i=0;i<ids.length;i++){
   const id=ids[i],e=manifest.条目.find(r=>r.编号===id);
   chk(!!e&&e.目标===expect[i]&&e.演示生成===expect[i],id+" manifest count");
   try {
    const [header,...rows]=parse(files[id]);
    chk(!!e&&JSON.stringify(header)===JSON.stringify(e.字段),id+" header mismatch");
    chk(new Set(header).size===header.length,id+" duplicate header");
    chk(rows.length===expect[i],id+" row count");
    const records=[];const map=new Map();
    for(const row of rows){
      chk(row.length===header.length,id+" width mismatch");
      const r=Object.fromEntries(header.map((k,j)=>[k,row[j]??""]));const k=r.记录ID;
      chk(new RegExp("^DEMO-WG04-"+id+"-\\d{5}$").test(k)&&!all.has(k),id+" duplicate or non-demo id "+k);
      all.add(k);map.set(k,r);records.push(r);
      chk(r.演示批次==="WG04-DEMO-001"&&r.数据性质==="仅演示-非真实疫情-禁止生产导入",id+" missing isolation marker "+k);
      for(const [key,value] of Object.entries(r)){if(key.endsWith("日期"))chk(date(value),k+" invalid date "+key);if(key==="模拟病种编码")chk(/^DEMO-D\d{2}$/.test(value),k+" disease code");if(key==="模拟监测点")chk(/^DEMO-S\d{2}$/.test(value),k+" site code");}
    }
    tables[id]=records;maps[id]=map;counts[id]=records.length;total+=records.length;
   }catch(err){errors.push(id+" "+String(err));tables[id]=[];maps[id]=new Map();}
 }
 const T=n=>tables["04-"+String(n).padStart(2,"0")], M=n=>maps["04-"+String(n).padStart(2,"0")];
 function link(n,key,r){const p=M(n).get(r[key]);chk(!!p,r.记录ID+" missing "+key);return p}
 function same(a,b,keys,r){if(a&&b)for(const k of keys)chk(a[k]===b[k],r.记录ID+" mismatch "+k)}
 function after(a,ka,b,kb,r){if(a&&b)chk(a[ka]>=b[kb],r.记录ID+" date order "+ka)}
 function uniqueCoverage(rows,key,parent,label){const values=rows.map(r=>r[key]);chk(new Set(values).size===values.length&&values.length===parent.size&&values.every(v=>parent.has(v)),label+" coverage")}
 for(const r of T(2)){let p=link(1,"监测记录ID",r);same(r,p,["模拟病种编码","模拟监测点"],r);after(r,"报告日期",p,"监测日期",r)}
 for(const r of T(3)){let p=link(2,"报告卡ID",r);if(p)chk(r.审核结果===p.审核状态,r.记录ID+" review mismatch");after(r,"审核日期",p,"报告日期",r)}
 uniqueCoverage(T(3),"报告卡ID",M(2),"review");
 for(const r of T(5))chk(num(r.测试阈值)&&Number(r.测试阈值)>0&&num(r.测试窗口天数)&&Number(r.测试窗口天数)>0&&r.配置状态==="仅测试禁用生产",r.记录ID+" unsafe threshold");
 for(const r of T(4)){let p=link(1,"关联监测记录ID",r),q=link(5,"阈值配置ID",r);same(r,p,["模拟病种编码","模拟监测点"],r);same(r,q,["模拟病种编码","模拟监测点","测试阈值"],r);after(r,"预警日期",p,"监测日期",r);chk(num(r.测试阈值)&&num(r.模拟观测值)&&Number(r.模拟观测值)>Number(r.测试阈值),r.记录ID+" threshold trigger")}
 for(const r of T(6)){let p=link(4,"预警记录ID",r);after(r,"处置日期",p,"预警日期",r)}
 uniqueCoverage(T(6),"预警记录ID",M(4),"alert handling");
 for(const r of T(7)){let p=link(1,"监测记录ID",r);same(r,p,["模拟病种编码"],r);after(r,"采样日期",p,"监测日期",r);after(r,"检测日期",r,"采样日期",r);chk(r.报告状态==="仅演示",r.记录ID+" lab reporting marker")}
 uniqueCoverage(T(7),"监测记录ID",M(1),"lab");
 const reported=new Set(T(2).map(r=>r.监测记录ID));
 for(const r of T(8)){let p=link(1,"关联监测记录ID",r);after(r,"发现日期",p,"监测日期",r);if(r.异常类型==="模拟漏报"){chk(!r.报告卡ID&&!reported.has(r.关联监测记录ID),r.记录ID+" omitted report mismatch")}else{let q=link(2,"报告卡ID",r);if(q)chk(q.监测记录ID===r.关联监测记录ID,r.记录ID+" report relation");after(r,"发现日期",q,"报告日期",r)}}
 for(const r of T(9)){let p=link(8,"异常记录ID",r);after(r,"整改日期",p,"发现日期",r)}
 uniqueCoverage(T(9),"异常记录ID",M(8),"quality correction");
 const agg=new Map(),seen=new Set();
 for(const r of T(2)){let k=r.报告日期.slice(0,7)+"|"+r.模拟病种编码;let a=agg.get(k)||[0,0,0];a[0]++;if(r.审核状态==="模拟通过")a[1]++;else if(r.审核状态==="模拟退回")a[2]++;else chk(false,r.记录ID+" unsupported review status");agg.set(k,a)}
 for(const r of T(10)){let k=r.模拟统计月份+"|"+r.模拟病种编码;let a=agg.get(k)||[0,0,0];let vals=[r.模拟报告卡数,r.模拟审核通过数,r.模拟审核退回数];chk(!seen.has(k)&&/^2025-(0[1-9]|1[0-2])$/.test(r.模拟统计月份)&&vals.every(num)&&vals.every((v,i)=>Number(v)===a[i]),r.记录ID+" report aggregate");seen.add(k)}
 chk([...agg.keys()].every(k=>seen.has(k)),"missing aggregate");
 for(const r of T(11)){let p=link(4,"预警记录ID",r),q=link(6,"处置记录ID",r);if(q)chk(q.预警记录ID===r.预警记录ID,r.记录ID+" handling relation");after(r,"措施日期",p,"预警日期",r);after(r,"措施日期",q,"处置日期",r)}
 uniqueCoverage(T(11),"预警记录ID",M(4),"prevention measures");
 for(const r of T(12))chk(num(r.模拟覆盖人数),r.记录ID+" invalid count");
 for(const r of T(13))chk(num(r.模拟参训人数),r.记录ID+" invalid count");
 for(const r of T(14)){chk(r.来源业务编号!=="04-14"&&!!maps[r.来源业务编号]?.has(r.来源记录ID)&&r.样本用途.includes("非官方模板"),r.记录ID+" export reference or marker")}
 chk(total===13100&&all.size===13100,"total unique records");
 return {passed:errors.length===0,total,counts,errors};
}
const root=dirname(fileURLToPath(import.meta.url));
const manifest=JSON.parse(readFileSync(join(root,'_生成与离线校验清单.json'),'utf8'));
const files=Object.fromEntries(manifest.条目.map(e=>[e.编号,readFileSync(join(root,e.CSV),'utf8')]));
const result=validate(files,manifest);
console.log(JSON.stringify(result,null,2));
process.exitCode=result.passed?0:1;
