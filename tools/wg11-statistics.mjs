// WG11: read-only, aggregate-only offline acceptance tool. Node.js >= 18.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
function parseCsv(text){
  text=text.replace(/^\uFEFF/,""); const rows=[];let row=[],cell="",q=false,closed=false;
  for(let i=0;i<text.length;i++){let c=text[i];if(q){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"'){q=false;closed=true;}else cell+=c;continue;}
    if(c==='"'){if(cell||closed)throw Error("invalid CSV quote");q=true;continue;}
    if(c===','||c==='\r'||c==='\n'){row.push(cell);cell="";closed=false;if(c!==','){if(c==='\r'&&text[i+1]==='\n')i++;if(row.some(x=>x!==""))rows.push(row);row=[];}continue;}
    if(closed)throw Error("invalid CSV after quote");cell+=c;
  }
  if(q)throw Error("unterminated CSV quote");if(row.length||cell||closed){row.push(cell);if(row.some(x=>x!==""))rows.push(row);}
  const header=rows.shift();if(!header||header.some(x=>!x)||new Set(header).size!==header.length)throw Error("invalid CSV header");
  return {header,rows:rows.map((r,i)=>{if(r.length!==header.length)throw Error("CSV column mismatch at record "+(i+1));return Object.fromEntries(header.map((h,j)=>[h,r[j].trim()]));})};
}
function buildReport(input,asOf){
  const date=s=>{if(typeof s!=="string"||!/^\d{4}-\d{2}-\d{2}(?:$|[ T]\d{2}:\d{2}:\d{2}$)/.test(s))return null;const d=s.slice(0,10),t=new Date(d+"T00:00:00Z");return !Number.isNaN(+t)&&t.toISOString().slice(0,10)===d?d:null;};
  if(date(asOf)!==asOf)throw Error("as-of must be YYYY-MM-DD");
  const first=new Date(asOf.slice(0,7)+"-01T00:00:00Z");first.setUTCMonth(first.getUTCMonth()-35);const start=first.toISOString().slice(0,10),months=[];
  for(let i=0;i<36;i++){const t=new Date(first);t.setUTCMonth(t.getUTCMonth()+i);months.push(t.toISOString().slice(0,7));}
  const checks={},sources={},reports={},unknown="未分类/未知";
  const mark=(id,ok,reason)=>{checks[id]={status:ok?"OFFLINE_PASS":"BLOCKED",reason};};
  const read=(name,cols,id="ID")=>{
    const v=input[name];if(!v){sources[name]={status:"MISSING"};return null;}
    if(v.error){sources[name]={status:"INVALID",reason:v.error};return null;}
    const missing=cols.filter(c=>!v.header.includes(c));if(missing.length){sources[name]={status:"INVALID",missingColumns:missing};return null;}
    const seen=new Set();let invalidKeys=0;for(const r of v.rows){if(!r[id]||seen.has(r[id]))invalidKeys++;else seen.add(r[id]);}
    sources[name]={status:invalidKeys?"INVALID_KEYS":"AVAILABLE",rows:v.rows.length,invalidKeys,primaryKey:id};return invalidKeys?null:v.rows;
  };
  const bucket=(rows,fn)=>{const m=new Map();for(const row of rows){const k=fn(row)||unknown;m.set(k,(m.get(k)||0)+1);}return [...m].sort((a,b)=>a[0].localeCompare(b[0])).map(([key,count])=>({key,count}));};
  const sum=(g)=>g.reduce((a,x)=>a+x.count,0);
  const grouping=(rows,fn)=>{const groups=bucket(rows,fn);return {detailCount:rows.length,groups,reconciled:sum(groups)===rows.length&&groups.every(g=>rows.filter(r=>(fn(r)||unknown)===g.key).length===g.count)};};
  const filterDate=(rows,col)=>{let invalid=0,future=0,outside=0;const selected=[];for(const r of rows){const d=date(r[col]);if(!d)invalid++;else if(d>asOf)future++;else if(d<start)outside++;else selected.push({...r,_date:d});}return {selected,invalid,future,outside};};
  const trend=(f)=>{const r=f.selected;const monthMap=new Map(bucket(r,x=>x._date.slice(0,7)).map(x=>[x.key,x.count]));const month=months.map(key=>({key,count:monthMap.get(key)||0,observed:monthMap.has(key)}));const day=grouping(r,x=>x._date),quarter=grouping(r,x=>x._date.slice(0,4)+"-Q"+(Math.floor((Number(x._date.slice(5,7))-1)/3)+1)),year=grouping(r,x=>x._date.slice(0,4));return {detailCount:r.length,invalidDate:f.invalid,futureDate:f.future,outsideWindow:f.outside,month,day:day.groups,quarter:quarter.groups,year:year.groups,reconciled:sum(month)===r.length&&day.reconciled&&quarter.reconciled&&year.reconciled&&month.every(x=>r.filter(y=>y._date.startsWith(x.key)).length===x.count)};};
  const caseRows=read("cases",["ID","病例编号","登记日期","病症名称","状态","居住地址"]);
  let cases=null,caseTrend=null;
  if(caseRows){const ids=new Set();let duplicateCaseNumber=0;for(const r of caseRows){if(!r["病例编号"]||ids.has(r["病例编号"]))duplicateCaseNumber++;else ids.add(r["病例编号"]);}sources.cases.invalidBusinessKeys=duplicateCaseNumber;if(!duplicateCaseNumber){cases=filterDate(caseRows,"登记日期");caseTrend=trend(cases);reports.caseRegistrations={source:"病例录入（登记记录，不等同法定传染病报告或确诊病例）",...caseTrend};reports.diseaseDistribution=grouping(cases.selected,r=>r["病症名称"]);reports.caseStatus=grouping(cases.selected,r=>r["状态"]);}}
  const surveillance=read("surveillance",["记录ID","模拟病种编码","监测日期","监测状态"],"记录ID");
  if(surveillance){const f=filterDate(surveillance,"监测日期");reports.infectiousSurveillance={source:"WG04模拟传染病监测记录（非真实患者或法定报告）",...trend(f),disease:grouping(f.selected,r=>r["模拟病种编码"])};}
  const s=reports.infectiousSurveillance;
  mark("11-02",!!s&&s.detailCount>0&&s.reconciled&&!s.invalidDate&&!s.futureDate&&!s.disease.groups.some(x=>x.key===unknown),"传染病监测趋势需WG04数据；病例登记趋势独立展示，不替代监测。");
  mark("11-03",!!reports.diseaseDistribution&&reports.diseaseDistribution.detailCount>0&&!cases.invalid&&!cases.future&&reports.diseaseDistribution.reconciled&&!reports.diseaseDistribution.groups.some(x=>x.key===unknown),"病例病症名称分组；病种编码与法定分类另需审核。");
  const regionMap=read("regions",["行政区划代码","行政区划名称","地址匹配词"],"地址匹配词");
  if(cases&&regionMap&&regionMap.length&&regionMap.every(r=>/^\d{6}(?:\d{3}){0,2}$/.test(r["行政区划代码"])&&r["行政区划名称"]&&r["地址匹配词"])){
    const byCode=new Map();let conflict=false;for(const r of regionMap){const k=r["行政区划代码"],n=r["行政区划名称"];if(byCode.has(k)&&byCode.get(k)!==n)conflict=true;byCode.set(k,n);}
    if(!conflict)reports.regionDistribution=grouping(cases.selected,r=>{const address=r["居住地址"];const hits=regionMap.filter(x=>address.includes(x["地址匹配词"])).sort((a,b)=>b["地址匹配词"].length-a["地址匹配词"].length);if(!hits.length)return unknown;const codes=new Set(hits.filter(x=>x["地址匹配词"].length===hits[0]["地址匹配词"].length).map(x=>x["行政区划代码"]));return codes.size===1?hits[0]["行政区划代码"]+" "+hits[0]["行政区划名称"]:unknown;});
  }
  mark("11-04",!!reports.regionDistribution&&reports.regionDistribution.detailCount>0&&!cases.invalid&&!cases.future&&reports.regionDistribution.reconciled&&!reports.regionDistribution.groups.some(x=>x.key===unknown),"必须提供审核后的行政区划映射；未知或歧义地址不猜测、不输出原始地址。");
  const flow=read("flow",["ID","病例编号","创建时间","流调状态"]);
  const completed=read("flowCompleted",["ID","病例编号","流调状态"]);
  if(flow){const f=filterDate(flow,"创建时间"),g=grouping(f.selected,r=>r["流调状态"]);reports.investigation={...g,source:"开展流调（按任务ID去重校验）",invalidDate:f.invalid,futureDate:f.future,knownCompleted:f.selected.filter(r=>r["流调状态"]==="完成流调").length};}
  if(completed)reports.investigationCompletedView=grouping(completed,r=>r["流调状态"]);
  const flowMap=read("flowMap",["映射ID","来源","记录ID","统一任务ID","统一状态"],"映射ID");let flowPass=false;
  if(flow&&completed&&flowMap&&flow.length&&completed.length){const expected=new Map();for(const [source,rows] of [["开展流调",flow],["流调完成情况",completed]])for(const row of rows)expected.set(JSON.stringify([source,row.ID]),row);
    const seen=new Set(),canonical=new Map(),sourceTask=new Set();let invalid=0;
    for(const row of flowMap){const source=row["来源"],k=JSON.stringify([source,row["记录ID"]]),id=row["统一任务ID"],status=row["统一状态"],original=expected.get(k),sk=JSON.stringify([source,id]);
      if(!original||seen.has(k)||sourceTask.has(sk)||!id||!["未开始","进行中","待复核","已完成","已取消"].includes(status)){invalid++;continue;}
      seen.add(k);sourceTask.add(sk);const prev=canonical.get(id);if(prev&&(prev.status!==status||prev.caseNumber!==original["病例编号"]))invalid++;
      if(!prev)canonical.set(id,{status,caseNumber:original["病例编号"],sources:new Set([source])});else prev.sources.add(source);}
    const missing=expected.size-seen.size,orphanCompleted=[...canonical.values()].filter(x=>x.sources.has("流调完成情况")&&!x.sources.has("开展流调")).length;
    const active=filterDate(flow,"创建时间"),windowIds=new Set(active.selected.map(x=>x.ID));
    const selected=flowMap.filter(x=>x["来源"]==="开展流调"&&windowIds.has(x["记录ID"]));const g=grouping(selected,x=>x["统一状态"]);
    reports.investigationCanonical={...g,invalid,missing,orphanCompleted};
    flowPass=!invalid&&!missing&&!orphanCompleted&&!active.invalid&&!active.future&&g.detailCount>0&&g.reconciled;
  }
  mark("11-05",flowPass,"原始视图独立展示；经审核的统一任务ID/状态映射完整、无冲突且可对账时才通过离线门禁。");
  const tasks=read("tasks",["ID","协查任务时间","协查状态","协查任务名称"]);
  const local=read("local",["ID","协查任务名称","登记日期","流调状态"]);
  const external=read("external",["ID","协查任务名称","登记日期","流调状态"]);
  if(tasks){const f=filterDate(tasks,"协查任务时间");reports.collaborationTasks={...grouping(f.selected,r=>r["协查状态"]),invalidDate:f.invalid,futureDate:f.future,source:"协查任务，原始是/否状态不擅自转换"};}
  if(local){const f=filterDate(local,"登记日期");reports.localCollaboration={...grouping(f.selected,r=>r["流调状态"]),invalidDate:f.invalid,futureDate:f.future};}
  if(external){const f=filterDate(external,"登记日期");reports.externalCollaboration={...grouping(f.selected,r=>r["流调状态"]),invalidDate:f.invalid,futureDate:f.future};}
  const taskLinks=read("taskLinks",["关联ID","来源","记录ID","任务ID"],"关联ID");
  const taskStatuses=read("taskStatuses",["原始状态","统一状态"],"原始状态");let taskPass=false;
  if(tasks&&local&&external&&taskLinks&&taskStatuses&&tasks.length){const taskIds=new Set(tasks.map(x=>x.ID)),expected=new Set();for(const [name,rows] of [["本区协查",local],["外区协查",external]])for(const row of rows)expected.add(JSON.stringify([name,row.ID]));
    let invalid=0;const seen=new Set();for(const row of taskLinks){const k=JSON.stringify([row["来源"],row["记录ID"]]);if(!expected.has(k)||seen.has(k)||!taskIds.has(row["任务ID"])){invalid++;continue;}seen.add(k);}
    const missing=expected.size-seen.size,states=new Map(taskStatuses.map(x=>[x["原始状态"],x["统一状态"]]));
    const f=filterDate(tasks,"协查任务时间"),g=grouping(f.selected,x=>states.get(x["协查状态"]));const invalidStates=tasks.filter(x=>!["未开始","进行中","已完成","已取消"].includes(states.get(x["协查状态"]))).length;
    reports.collaborationCanonical={...g,linkedCases:seen.size,invalid,missing,invalidStates};taskPass=!invalid&&!missing&&!invalidStates&&!f.invalid&&!f.future&&g.detailCount>0&&g.reconciled;}
  mark("11-06",taskPass,"任务与本区/外区病例独立统计；统一统计需真实任务ID关联及审核后的状态字典。");
  const chronic=read("chronic",["记录ID","监测日期","病种","行政区划代码","年龄组","性别"],"记录ID");
  if(chronic){const f=filterDate(chronic,"监测日期");reports.chronic={...trend(f),dimensions:Object.fromEntries(["病种","行政区划代码","年龄组","性别"].map(k=>[k,grouping(f.selected,r=>r[k])]))};}
  mark("11-07",!!reports.chronic&&reports.chronic.detailCount>0&&reports.chronic.reconciled&&!reports.chronic.invalidDate&&!reports.chronic.futureDate&&Object.values(reports.chronic.dimensions).every(g=>g.reconciled&&!g.groups.some(x=>x.key===unknown)),"使用独立慢病监测记录，不用病症库字典或病例登记替代。");
  const risk=read("risk",["记录ID","监测日期","危害因素","风险等级","行政区划代码"],"记录ID");
  if(risk){const f=filterDate(risk,"监测日期");reports.healthRisk={...trend(f),dimensions:Object.fromEntries(["危害因素","风险等级","行政区划代码"].map(k=>[k,grouping(f.selected,r=>r[k])]))};}
  mark("11-08",!!reports.healthRisk&&reports.healthRisk.detailCount>0&&reports.healthRisk.reconciled&&!reports.healthRisk.invalidDate&&!reports.healthRisk.futureDate&&Object.values(reports.healthRisk.dimensions).every(g=>g.reconciled&&!g.groups.some(x=>x.key===unknown)),"使用危害因素监测结果，风险阈值配置不等同风险事件。");
  const inventory=read("inventory",["ID","物资编号","批次号","仓库","计量单位","剩余数量","可用数量","在途数量"]);
  const inbound=read("inbound",["ID","物资明细"]),outbound=read("outbound",["ID","物资明细"]);
  const ledger=read("ledger",["物资编号","批次号","仓库","计量单位","期初数量","入库数量","出库数量","截止日期","台账行ID"],"台账行ID");
  const number=x=>/^\d+$/.test(x??"")&&Number.isSafeInteger(Number(x))?Number(x):null;
  const key=r=>JSON.stringify(["物资编号","批次号","仓库","计量单位"].map(k=>r[k]));
  let ledgerPass=false;
  if(inventory){const grouped=new Map(),inv=new Map();let invalidQuantity=0,invalidStockKey=0;for(const r of inventory){const nums=["剩余数量","可用数量","在途数量"].map(k=>number(r[k]));if(nums.some(x=>x===null)){invalidQuantity++;continue;}if(["物资编号","批次号","仓库","计量单位"].some(k=>!r[k])||inv.has(key(r))){invalidStockKey++;continue;}inv.set(key(r),nums[0]);const a=grouped.get(r["计量单位"])||{unit:r["计量单位"],remaining:0,available:0,inTransit:0,records:0};a.remaining+=nums[0];a.available+=nums[1];a.inTransit+=nums[2];a.records++;grouped.set(a.unit,a);}
    const units=[...grouped.values()];let ledgerMismatch=null;if(ledger){const seen=new Set();ledgerMismatch=0;for(const r of ledger){const k=key(r),n=["期初数量","入库数量","出库数量"].map(c=>number(r[c]));if(seen.has(k)||r["截止日期"]!==asOf||n.some(x=>x===null)||!inv.has(k)||n[0]+n[1]-n[2]!==inv.get(k))ledgerMismatch++;seen.add(k);}ledgerMismatch+=[...inv.keys()].filter(k=>!seen.has(k)).length;ledgerPass=!ledgerMismatch&&!invalidQuantity&&!invalidStockKey&&inv.size>0;}
    reports.inventory={source:"应急物资库快照，单位分组，不能跨单位求和",detailCount:inventory.length,units,invalidQuantity,invalidStockKey,ledgerMismatch,ledgerReconciled:ledgerPass,inboundDocuments:inbound?.length??null,outboundDocuments:outbound?.length??null,reconciled:!invalidQuantity&&!invalidStockKey&&units.reduce((n,u)=>n+u.records,0)===inventory.length&&units.every(u=>["剩余数量","可用数量","在途数量"].every((c,i)=>inventory.filter(r=>r["计量单位"]===u.unit).reduce((n,r)=>n+(number(r[c])??0),0)===[u.remaining,u.available,u.inTransit][i]))};
  }
  mark("11-09",ledgerPass&&!!reports.inventory?.reconciled,"按批次、仓库、单位对账，需真实结构化期初/入/出库数量；单据文本不能当数量。");
  const teams=read("teams",["ID","队伍名称"]),members=read("members",["ID","任务次数","任务完成数"]);
  const membership=read("membership",["关联ID","队员ID","队伍ID"],"关联ID");let teamPass=false;
  if(teams&&members){const teamIds=new Set(teams.map(r=>r.ID)),memberIds=new Set(members.map(r=>r.ID));let invalidTaskCounts=0;for(const r of members){const total=number(r["任务次数"]),done=number(r["任务完成数"]);if(total===null||done===null||done>total)invalidTaskCounts++;}
    reports.emergencyTeams={teamCount:teams.length,memberCount:members.length,invalidTaskCounts,membership:null};if(membership){const seen=new Set(),assigned=new Set(),counts=new Map(teams.map(t=>[t.ID,0]));let invalid=0;for(const r of membership){const k=JSON.stringify([r["队员ID"],r["队伍ID"]]);if(seen.has(k)||!memberIds.has(r["队员ID"])||!teamIds.has(r["队伍ID"])){invalid++;continue;}seen.add(k);assigned.add(r["队员ID"]);counts.set(r["队伍ID"],counts.get(r["队伍ID"])+1);}const unassigned=members.length-assigned.size;reports.emergencyTeams.membership={invalid,unassigned,uniqueAssignedMembers:assigned.size,membershipCount:seen.size,teamSizeDistribution:bucket([...counts.values()].map(n=>({size:String(n)})),r=>r.size)};teamPass=!invalid&&!unassigned&&!invalidTaskCounts;}
  }
  mark("11-10",teamPass,"队伍与人员独立计数；需真实成员关联，任务完成数必须为合法数字。");
  const coverage=s??caseTrend;
  reports.coverage={monthsRequested:36,start,end:asOf,currentMonthPartial:true,source:s?"WG04监测":caseTrend?"病例登记（非传染病监测）":null,observedMonths:coverage?.month.filter(x=>x.observed).length??null,emptyMonths:coverage?.month.filter(x=>!x.observed).map(x=>x.key)??null};
  mark("11-11",!!s&&s.month.every(x=>x.observed)&&!s.invalidDate&&!s.futureDate,"36个月含截止日所在月；空月份只表示快照无记录，不证明业务真实为零。");
  const panels=["caseRegistrations","infectiousSurveillance","diseaseDistribution","regionDistribution","investigation","collaborationTasks","chronic","healthRisk","inventory","emergencyTeams"];
  reports.home=Object.fromEntries(panels.map(k=>[k,reports[k]??null]).map(([k,v])=>[k,v?{count:v.detailCount??v.teamCount??null,scope:k==="inventory"||k==="emergencyTeams"?"snapshot":"window"}:null]));
  mark("11-01",panels.every(k=>reports.home[k]!==null)&&["11-02","11-03","11-04","11-05","11-06","11-07","11-08","11-09","11-10"].every(k=>checks[k].status==="OFFLINE_PASS"),"首页从同一计算结果取值；缺失指标为null，不填充示例数字。");
  const recs=Object.entries(reports).filter(([,v])=>typeof v.reconciled==="boolean");const failures=recs.filter(([,v])=>!v.reconciled).map(([k])=>k);
  reports.reconciliation={checked:recs.map(([k])=>k),failed:failures,scope:"离线快照的分组、趋势、库存单位汇总与同口径明细；不代表线上接口或数据库对账。"};
  mark("11-12",false,"离线对账已执行并输出失败项；仍需平台同权限、同时间、同业务口径的报表接口与明细独立回源对账。");
  return {schemaVersion:1,dataNature:"DEMO_OR_EXPORTED_SNAPSHOT_ONLY",asOf,window:{start,end:asOf},sources,checks,reports,productionAccepted:false};
}
function renderHtml(report){
  const esc=s=>String(s??"未提供").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const table=(rows)=>`<table><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const bars=groups=>{const max=Math.max(1,...groups.map(g=>g.count));return groups.map(g=>`<div class="row"><span>${esc(g.key)}</span><i style="width:${g.count/max*100}%"></i><b>${esc(g.count)}</b></div>`).join("");};
  const block=(name,g)=>`<section><h2>${esc(name)}</h2>${g?bars(g):"<p>缺少可验证数据</p>"}</section>`;
  const r=report.reports;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>WG11 演示数据统计</title><style>body{font:16px system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;background:#f3f6fa;color:#17334c}section{background:white;padding:1rem 1.3rem;margin:1rem 0;border-radius:8px}h2{font-size:1.15rem}table{width:100%;border-collapse:collapse}td{border-bottom:1px solid #ddd;padding:.5rem;vertical-align:top}.row{display:grid;grid-template-columns:minmax(110px,24%) 1fr 3rem;align-items:center;gap:.5rem;margin:.3rem 0}.row i{display:block;background:#1b8196;height:.7rem;min-width:0}small{color:#555}</style><h1>WG11 统计与对账</h1><p>仅演示/导出快照，非生产数据。区间 ${esc(report.window.start)} 至 ${esc(report.asOf)}；未观察月份不代表真实零。库存及队伍为快照。</p><section><h2>验收状态</h2>${table(Object.entries(report.checks).map(([k,v])=>[k,v.status,v.reason]))}</section><section><h2>首页总览</h2>${table(Object.entries(r.home).map(([k,v])=>[k,v?.count??"缺失",v?.scope??""]))}</section>${block("病例登记月趋势",r.caseRegistrations?.month)}${block("传染病监测月趋势",r.infectiousSurveillance?.month)}${block("病例病种分布",r.diseaseDistribution?.groups)}${block("区域分布",r.regionDistribution?.groups)}${block("流调任务状态",r.investigation?.groups)}${block("协查任务状态",r.collaborationTasks?.groups)}${block("慢病病种分布",r.chronic?.dimensions["病种"]?.groups)}${block("健康危害风险等级",r.healthRisk?.dimensions["风险等级"]?.groups)}<section><h2>库存按单位</h2>${r.inventory?table([["单位","剩余","可用","在途"],...r.inventory.units.map(x=>[x.unit,x.remaining,x.available,x.inTransit])]):"<p>缺少数据</p>"}</section><section><h2>应急队伍</h2>${r.emergencyTeams?table([["队伍",r.emergencyTeams.teamCount],["队员",r.emergencyTeams.memberCount],["无效任务次数记录",r.emergencyTeams.invalidTaskCounts]]):"<p>缺少数据</p>"}</section><section><h2>覆盖与对账</h2>${table([["观察月份",r.coverage.observedMonths??"未知"],["已检查报表",r.reconciliation.checked.join(", ")],["对账异常",r.reconciliation.failed.join(", ")||"无（仅已检查范围）"]])}</section></html>`;
}
function selfTest(){
  const assert=(x,m)=>{if(!x)throw Error("self-test: "+m);};
  const sample=parseCsv('\uFEFFID,病例编号,登记日期,病症名称,状态,居住地址\r\n1,A,2026-12-02,"甲,病",已登记,甲区\r\n2,B,2024-01-01,乙病,已登记,乙区\r\n3,C,2026-12-04,甲病,已登记,甲区\r\n4,D,2026-02-30,乙病,已登记,乙区\r\n');
  const region=parseCsv("行政区划代码,行政区划名称,地址匹配词\n510113,甲区,甲区\n510114,乙区,乙区\n");
  const inventory=parseCsv("ID,物资编号,批次号,仓库,计量单位,剩余数量,可用数量,在途数量\n1,M,B,W,盒,5,4,2\n2,N,B,W,瓶,9,7,0\n");
  const ledger=parseCsv("台账行ID,物资编号,批次号,仓库,计量单位,期初数量,入库数量,出库数量,截止日期\n1,M,B,W,盒,3,4,2,2026-12-03\n2,N,B,W,瓶,9,0,0,2026-12-03\n");
  let r=buildReport({cases:sample,regions:region,inventory,ledger},"2026-12-03");
  assert(r.window.start==="2024-01-01"&&r.reports.caseRegistrations.month.length===36,"36-month boundary");
  assert(r.reports.caseRegistrations.detailCount===2&&r.reports.caseRegistrations.futureDate===1&&r.reports.caseRegistrations.invalidDate===1,"date exclusions");
  assert(r.reports.diseaseDistribution.groups.some(x=>x.key==="甲,病"),"CSV quoted field");
  assert(r.reports.regionDistribution.groups.length===2,"region mapping");
  assert(r.reports.inventory.units.length===2&&r.checks["11-09"].status==="OFFLINE_PASS","unit and ledger");
  assert(r.checks["11-02"].status==="BLOCKED"&&r.reports.home.chronic===null&&!r.productionAccepted,"missing data fails closed");
  const bad={header:sample.header,rows:[sample.rows[0],sample.rows[0]]};
  assert(buildReport({cases:bad},"2026-12-03").sources.cases.status==="INVALID_KEYS","duplicate primary key");
  const wrong={header:ledger.header,rows:ledger.rows.map(x=>({...x,["出库数量"]:"100"}))};
  assert(buildReport({inventory,ledger:wrong},"2026-12-03").checks["11-09"].status==="BLOCKED","ledger mismatch");
  let rejected=false;try{parseCsv("a,b\n1,2,3\n");}catch{rejected=true;}assert(rejected,"malformed CSV");
  const html=renderHtml(r);assert(html.includes("未观察月份")&&!html.includes("甲区</td><td>乙区"),"aggregate dashboard");
  const empty={header:sample.header,rows:[]};assert(buildReport({cases:empty},"2026-12-03").checks["11-03"].status==="BLOCKED","empty data cannot pass");
  const flow=parseCsv("ID,病例编号,创建时间,流调状态\nF,C,2026-12-02,完成流调\n"),flowCompleted=parseCsv("ID,病例编号,流调状态\nV,C,已完成\n");
  const flowMap=parseCsv("映射ID,来源,记录ID,统一任务ID,统一状态\n1,开展流调,F,T,已完成\n2,流调完成情况,V,T,已完成\n");
  assert(buildReport({flow,flowCompleted,flowMap},"2026-12-03").checks["11-05"].status==="OFFLINE_PASS","canonical flow link");
  const conflict={header:flowMap.header,rows:[flowMap.rows[0],{...flowMap.rows[1],["统一状态"]:"进行中"}]};
  assert(buildReport({flow,flowCompleted,flowMap:conflict},"2026-12-03").checks["11-05"].status==="BLOCKED","conflicting flow state");
  const tasks=parseCsv("ID,协查任务时间,协查状态,协查任务名称\nT,2026-12-02,是,测试任务\n"),local=parseCsv("ID,协查任务名称,登记日期,流调状态\nL,测试任务,2026-12-02,已完成\n"),external=parseCsv("ID,协查任务名称,登记日期,流调状态\nE,测试任务,2026-12-02,已完成\n");
  const taskLinks=parseCsv("关联ID,来源,记录ID,任务ID\n1,本区协查,L,T\n2,外区协查,E,T\n"),taskStatuses=parseCsv("原始状态,统一状态\n是,已完成\n");
  assert(buildReport({tasks,local,external,taskLinks,taskStatuses},"2026-12-03").checks["11-06"].status==="OFFLINE_PASS","canonical task link");
  const broken={header:taskLinks.header,rows:[taskLinks.rows[0],{...taskLinks.rows[1],["任务ID"]:"missing"}]};
  assert(buildReport({tasks,local,external,taskLinks:broken,taskStatuses},"2026-12-03").checks["11-06"].status==="BLOCKED","orphan task link");
  return {assertions:15,status:"PASS"};
}
const paths={
  "cases": "演示数据/病例录入.csv",
  "flow": "演示数据/开展流调.csv",
  "flowCompleted": "演示数据/流调完成情况.csv",
  "tasks": "演示数据/协查任务.csv",
  "local": "演示数据/本区协查.csv",
  "external": "演示数据/外区协查.csv",
  "inventory": "演示数据/应急物资库.csv",
  "inbound": "演示数据/应急物资入库单.csv",
  "outbound": "演示数据/应急物资出库单.csv",
  "teams": "演示数据/应急队伍.csv",
  "members": "演示数据/应急队员信息表.csv",
  "surveillance": "演示数据/WG04_传染病监测与预警_仅演示/CSV/04-01_传染病监测记录.csv",
  "regions": "WG11_统计输入/行政区划映射.csv",
  "chronic": "WG11_统计输入/慢病监测记录.csv",
  "risk": "WG11_统计输入/健康危害因素监测记录.csv",
  "ledger": "WG11_统计输入/物资库存台账.csv",
  "membership": "WG11_统计输入/应急队员归属.csv",
  "flowMap": "WG11_统计输入/流调统一状态映射.csv",
  "taskLinks": "WG11_统计输入/协查病例任务关联.csv",
  "taskStatuses": "WG11_统计输入/协查状态字典.csv"
};
export {parseCsv,buildReport,renderHtml,selfTest};
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv[2]==='--self-test'){console.log(JSON.stringify(selfTest()));}
 else {const asOf=process.argv[2],root=path.resolve(process.argv[3]||'.'),output=path.resolve(process.argv[4]||'wg11-output');if(!asOf)throw Error('Usage: node tools/wg11-statistics.mjs YYYY-MM-DD [repo-root] [output-directory]');const input={};for(const [key,relative] of Object.entries(paths)){try{input[key]=parseCsv(fs.readFileSync(path.join(root,relative),'utf8'));}catch(e){if(e.code!=='ENOENT')input[key]={error:'CSV read or parse failed'};}}const report=buildReport(input,asOf);fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2)+'\n');fs.writeFileSync(path.join(output,'dashboard.html'),renderHtml(report));console.log(JSON.stringify({checks:report.checks,reconciliation:report.reports.reconciliation,productionAccepted:false}));if(Object.values(report.checks).some(x=>x.status==='BLOCKED'))process.exitCode=2;}
}
