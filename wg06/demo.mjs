// WG06 deterministic synthetic fixture; no production endpoint or patient data.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const tables={"monitor":2000,"assessment":1000,"risk":1000,"intervention":800,"effect":800,"report":120,"external":1000};
function check(ok,msg){if(!ok)throw Error(msg)}

function id(prefix,i){return `WG06-DEMO-${prefix}-${String(i+1).padStart(5,"0")}`}

function addDays(date,n){const d=new Date(date+"T00:00:00Z");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}

function validDate(s){return typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s}

function validSite(s){return typeof s==="string"&&/^DEMO-SITE-(0[1-9]|10)$/.test(s)}

function level(score){return score>=70?"HIGH":score>=40?"MEDIUM":"LOW"}

function demoRow(prefix,i,fields){return {id:id(prefix,i),environment:"DEMO_ONLY",...fields}}

function externalToMonitor(r){
  check(r.environment==="DEMO_ONLY"&&r.source==="DEMO_EXTERNAL"&&/^WG06-DEMO-X-\d{5}$/.test(r.id)&&/^WG06-DEMO-M-\d{5}$/.test(r.monitor_id)&&validSite(r.site)&&validDate(r.date)&&Number.isInteger(r.value)&&r.value>=0&&r.value<=100&&r.metric==="DEMO_INDEX","invalid external payload");
  return {id:r.monitor_id,environment:"DEMO_ONLY",site:r.site,date:r.date,metric:r.metric,value:r.value,source:"DEMO_EXTERNAL",external_id:r.id}
}

function ingest(existing,batch){
  const state=new Map(existing.map(r=>[r.id,r])),sources=new Map(existing.filter(r=>r.external_id).map(r=>[r.external_id,r.id]));
  check(state.size===existing.length&&sources.size===existing.filter(r=>r.external_id).length,"duplicate existing identity");
  let inserted=0,skipped=0;
  for(const raw of batch){
    const row=externalToMonitor(raw),prior=state.get(row.id),sourceId=sources.get(raw.id);
    check(!sourceId||sourceId===row.id,"external id collision");
    if(prior){check(Object.keys(row).length===Object.keys(prior).length&&Object.keys(row).every(k=>prior[k]===row[k]),"changed payload conflict");skipped++}
    else {state.set(row.id,row);sources.set(raw.id,row.id);inserted++}
  }
  return {rows:[...state.values()],inserted,skipped};
}

function reportMetrics(data,site,month){
  const m=data.monitor.filter(r=>r.site===site&&r.date.slice(0,7)===month), mids=new Set(m.map(r=>r.id));
  const a=data.assessment.filter(r=>mids.has(r.monitor_id)),aids=new Set(a.map(r=>r.id));
  const risk=data.risk.filter(r=>aids.has(r.assessment_id)),rids=new Set(risk.map(r=>r.id));
  const act=data.intervention.filter(r=>rids.has(r.risk_id)),actids=new Set(act.map(r=>r.id));
  const eff=data.effect.filter(r=>actids.has(r.intervention_id));
  return {monitor_count:m.length,value_sum:m.reduce((s,r)=>s+r.value,0),assessment_count:a.length,high_count:risk.filter(r=>r.level==="HIGH").length,intervention_count:act.length,effect_count:eff.length,improvement_sum:eff.reduce((s,r)=>s+r.before-r.after,0)}
}

function generate(){
  const data={monitor:[],assessment:[],risk:[],intervention:[],effect:[],report:[],external:[]};
  for(let i=0;i<2000;i++){
    const g=i%120,site=`DEMO-SITE-${String(g%10+1).padStart(2,"0")}`,date=`2025-${String(Math.floor(g/10)+1).padStart(2,"0")}-${String(Math.floor(i/120)+1).padStart(2,"0")}`,metric="DEMO_INDEX",value=(i*37+13)%101;
    if(i<1000)data.monitor.push(demoRow("M",i,{site,date,metric,value,source:"DEMO_MANUAL",external_id:null}));
    else data.external.push(demoRow("X",i-1000,{monitor_id:id("M",i),site,date,metric,value,source:"DEMO_EXTERNAL"}));
  }
  const first=ingest(data.monitor,data.external);check(first.inserted===1000&&first.skipped===0,"first import count");data.monitor=first.rows;
  for(let i=0;i<1000;i++){
    const m=data.monitor[i<500?i:i+1000],a=demoRow("A",i,{monitor_id:m.id,date:addDays(m.date,1),score:m.value,rule:"DEMO_ONLY_V1"});data.assessment.push(a);
    data.risk.push(demoRow("R",i,{assessment_id:a.id,date:a.date,score:a.score,level:level(a.score)}))
  }
  const ranked=[...data.risk].sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,800);
  for(let i=0;i<ranked.length;i++){
    const r=ranked[i],act=demoRow("I",i,{risk_id:r.id,date:addDays(r.date,1),measure:r.level==="LOW"?"DEMO_PREVENTION":"DEMO_MITIGATION"});data.intervention.push(act);
    const before=r.score,after=Math.max(0,before-(i%13+1));data.effect.push(demoRow("E",i,{intervention_id:act.id,date:addDays(act.date,7),before,after,delta:before-after}))
  }
  for(let i=0;i<120;i++){
    const site=`DEMO-SITE-${String(i%10+1).padStart(2,"0")}`,month=`2025-${String(Math.floor(i/10)+1).padStart(2,"0")}`;
    data.report.push(demoRow("P",i,{site,month,date:"2026-02-01",...reportMetrics(data,site,month)}))
  }
  return {schema:"wg06-demo-v1",environment:"DEMO_ONLY",data};
}

function verify(bundle){
  check(bundle.schema==="wg06-demo-v1"&&bundle.environment==="DEMO_ONLY","not an isolated WG06 bundle");
  const d=bundle.data;check(d&&Object.keys(d).length===7,"table coverage");
  const idx={},globalIds=new Set(),prefix={monitor:"M",assessment:"A",risk:"R",intervention:"I",effect:"E",report:"P",external:"X"};
  for(const [k,n] of Object.entries(tables)){
    check(Array.isArray(d[k])&&d[k].length===n,`${k} count`);
    idx[k]=new Map();
    for(const r of d[k]){
      check(r.environment==="DEMO_ONLY"&&new RegExp(`^WG06-DEMO-${prefix[k]}-\\d{5}$`).test(r.id)&&!globalIds.has(r.id),`${k} identity/isolation`);
      globalIds.add(r.id);idx[k].set(r.id,r);
      check(validDate(r.date),`${k} date`)
    }
  }
  function ref(k,key){const x=idx[k].get(key);check(x,`orphan ${k}`);return x}
  function unique(rows,k){check(new Set(rows.map(r=>r[k])).size===rows.length,`duplicate ${k}`)}
  for(const m of d.monitor){
    check(validSite(m.site)&&m.metric==="DEMO_INDEX"&&Number.isInteger(m.value)&&m.value>=0&&m.value<=100,"monitor fields");
    if(m.source==="DEMO_EXTERNAL"){const raw=ref("external",m.external_id),converted=externalToMonitor(raw);check(Object.keys(converted).every(k=>m[k]===converted[k]),"external readback mismatch")}
    else check(m.source==="DEMO_MANUAL"&&m.external_id===null,"monitor source")
  }
  for(const x of d.external){const m=ref("monitor",x.monitor_id);check(m.external_id===x.id&&m.source==="DEMO_EXTERNAL","external reverse linkage")}
  unique(d.external,"monitor_id");
  check(d.monitor.filter(m=>m.source==="DEMO_EXTERNAL").length===1000,"external count");
  unique(d.assessment,"monitor_id");unique(d.risk,"assessment_id");unique(d.intervention,"risk_id");unique(d.effect,"intervention_id");
  for(const a of d.assessment){const m=ref("monitor",a.monitor_id);check(a.date>=m.date&&a.score===m.value&&a.rule==="DEMO_ONLY_V1","assessment mismatch")}
  for(const r of d.risk){const a=ref("assessment",r.assessment_id);check(r.date>=a.date&&r.score===a.score&&r.level===level(a.score),"risk mismatch")}
  for(const a of d.intervention){const r=ref("risk",a.risk_id);check(a.date>=r.date&&a.measure===(r.level==="LOW"?"DEMO_PREVENTION":"DEMO_MITIGATION"),"intervention mismatch")}
  for(const e of d.effect){const a=ref("intervention",e.intervention_id),r=ref("risk",a.risk_id);check(e.date>=a.date&&e.before===r.score&&Number.isInteger(e.after)&&e.after>=0&&e.after<=100&&e.delta===e.before-e.after,"effect mismatch")}
  const groups=new Set(),sum={monitor_count:0,value_sum:0,assessment_count:0,high_count:0,intervention_count:0,effect_count:0,improvement_sum:0};
  for(const p of d.report){
    const key=p.site+"/"+p.month;check(validSite(p.site)&&/^2025-(0[1-9]|1[0-2])$/.test(p.month)&&!groups.has(key)&&p.date>p.month+"-31","report scope");groups.add(key);
    const metrics=reportMetrics(d,p.site,p.month);check(metrics.monitor_count>0,"empty report");
    for(const [k,v] of Object.entries(metrics)){check(p[k]===v,`report ${k} mismatch`);sum[k]+=v}
  }
  check(sum.monitor_count===2000&&sum.assessment_count===1000&&sum.intervention_count===800&&sum.effect_count===800&&sum.value_sum===d.monitor.reduce((s,r)=>s+r.value,0)&&sum.high_count===d.risk.filter(r=>r.level==="HIGH").length&&sum.improvement_sum===d.effect.reduce((s,e)=>s+e.delta,0),"report totals");
  const replay=ingest(d.monitor,d.external);check(replay.inserted===0&&replay.skipped===1000&&replay.rows.length===2000,"replay idempotence");
  return {environment:"DEMO_ONLY",counts:{...tables},total:globalIds.size,report_totals:sum,first_import_inserted:1000,replay_inserted:replay.inserted,replay_skipped:replay.skipped,production_verified:false}
}

function selftest(){
  const b=generate(),result=verify(b);check(JSON.stringify(b)===JSON.stringify(generate()),"nondeterministic generation");
  const mutations=[
    ["missing row",d=>d.monitor.pop()],
    ["duplicate ID",d=>d.monitor[1].id=d.monitor[0].id],
    ["orphan assessment",d=>d.assessment[0].monitor_id="missing"],
    ["invalid risk",d=>d.risk[0].level="WRONG"],
    ["backwards intervention",d=>d.intervention[0].date="2000-01-01"],
    ["effect delta",d=>d.effect[0].delta++],
    ["wrong report",d=>d.report[0].monitor_count++],
    ["external mismatch",d=>d.external[0].value=(d.external[0].value+1)%101],
    ["production marker",d=>d.monitor[0].environment="PRODUCTION"],
    ["duplicate report group",d=>{d.report[1].site=d.report[0].site;d.report[1].month=d.report[0].month}]
  ];
  const rejected=[];
  function rejects(name,fn){let threw=false;try{fn()}catch(e){threw=true}check(threw,`negative accepted: ${name}`);rejected.push(name)}
  for(const [name,mutate] of mutations){const copy=JSON.parse(JSON.stringify(b));mutate(copy.data);rejects(name,()=>verify(copy))}
  const initial=b.data.monitor.slice(0,1000),raw=b.data.external[0];
  rejects("changed external duplicate",()=>ingest(initial,[raw,{...raw,value:(raw.value+1)%101}]));
  rejects("malformed external date",()=>ingest(initial,[{...raw,date:"2025-02-30"}]));
  rejects("external source collision",()=>ingest(initial,[raw,{...raw,monitor_id:id("M",1001)}]));
  check(initial.length===1000,"failed batch mutated source");
  return {...result,deterministic:true,negative_rejected:rejected,negative_count:rejected.length};
}
export {generate,verify,ingest,selftest};
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
 try {
 const [cmd,file,...extra]=process.argv.slice(2); check(extra.length===0,"unexpected arguments");
 if(cmd==="--self-test"&&!file) console.log(JSON.stringify(selftest(),null,2));
 else if(cmd==="--generate"&&file){const b=generate();const r=verify(b);writeFileSync(file,JSON.stringify(b,null,2)+"\n",{flag:"wx",mode:0o600});console.log(JSON.stringify(r,null,2));}
 else if(cmd==="--verify"&&file) console.log(JSON.stringify(verify(JSON.parse(readFileSync(file,"utf8"))),null,2));
 else throw Error("Usage: --self-test | --generate NEW_FILE | --verify FILE. Production operations forbidden.");
 } catch(e){ console.error(e.message);process.exitCode=2; }
}
