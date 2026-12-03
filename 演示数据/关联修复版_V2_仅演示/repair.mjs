// Deterministic isolated canonical replacement, not a live data importer.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {generate as generateRisk,verify as verifyRisk} from "../../wg06/demo.mjs";
function parseCsv(input){
  const s=input.replace(/^\uFEFF/,"");let rows=[],row=[],v="",q=false,closed=false;
  function field(){row.push(v);v="";closed=false}
  function line(){field();if(row.length!==1||row[0]!=="")rows.push(row);row=[]}
  for(let i=0;i<s.length;i++){let c=s[i];if(q){if(c==='"'&&s[i+1]==='"'){v+='"';i++}else if(c==='"'){q=false;closed=true}else v+=c;continue}if(c===','){field();continue}if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;line();continue}if(closed)throw Error("CSV after quote");if(c==='"'){if(v!=="")throw Error("CSV quote");q=true}else v+=c}
  if(q)throw Error("unterminated CSV");if(row.length||v||closed)line();const h=rows.shift();
  if(!h||new Set(h).size!==h.length||h.some(x=>!x)||rows.some(r=>r.length!==h.length))throw Error("CSV schema");
  return rows.map(r=>Object.fromEntries(h.map((k,i)=>[k,r[i]])));
}
function build(mon,lab){
  const mark="SYNTHETIC_DEMO_ONLY", t={};
  const id=(p,i)=>`DEMO-${p}-${String(i+1).padStart(5,"0")}`;
  const wgid=(p,i)=>`WG06-DEMO-${p}-${String(i+1).padStart(5,"0")}`;
  const day=(d,n)=>new Date(Date.parse(d+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);
  const add=(k,n,fn)=>t[k]=Array.from({length:n},(_,i)=>({...fn(i),data_class:mark}));
  if(mon.length!==3000||lab.length!==3000)throw Error("WG04 source count");
  const mi=new Map(mon.map((r,i)=>[r["记录ID"],i]));
  const labBy=new Map(lab.map(r=>[r["监测记录ID"],r]));
  if(mi.size!==3000||labBy.size!==3000||new Set(mon.map(r=>r["模拟对象编号"])).size!==3000)throw Error("WG04 source identity");
  const positive=mon.map((r,i)=>i).filter(i=>i<2600&&labBy.get(mon[i]["记录ID"])?.["模拟检测结果"]==="模拟阳性");
  if(positive.length<700)throw Error("WG04 positive cohort insufficient");
  const confirmSet=new Set(positive.slice(0,700)),screenSet=new Set(positive.slice(0,250));
  add("patients",3000,i=>({id:id("P",i),identity_token:id("DOC",i),source_object_id:mon[i]["模拟对象编号"],cohort:i<2600?"LEGACY_REPLACEMENT":"WG04_EXTENSION"}));
  add("events",450,i=>({id:id("EV",i),event_no:id("EVENTNO",i),display_name:`演示事件-${String(i%150+1).padStart(3,"0")}`,event_date:day("2024-01-01",i)}));
  add("cases",3000,i=>({id:id("C",i),case_no:id("CASENO",i),patient_id:id("P",i),identity_token:id("DOC",i),event_id:id("EV",i%450),monitor_id:mon[i]["记录ID"],registered_date:mon[i]["监测日期"],status:confirmSet.has(i)?"CONFIRMED":"UNDER_REVIEW",cohort:i<2600?"LEGACY_REPLACEMENT":"WG04_EXTENSION"}));
  function listRow(p,i,k){const c=t.cases[k];const l=labBy.get(c.monitor_id);return {id:id(p,i),case_id:c.id,case_no:c.case_no,patient_id:c.patient_id,identity_token:c.identity_token,lab_id:l["记录ID"],date:day(l["检测日期"],p==="CONF"?1:0)}}
  add("screening",250,i=>listRow("SCR",i,positive[i]));
  add("confirmed",700,i=>listRow("CONF",i,positive[i]));
  add("lab_case_links",3000,i=>{const l=lab[i],k=mi.get(l["监测记录ID"]);if(k===undefined)throw Error("orphan WG04 lab");return {id:id("LABLINK",i),lab_id:l["记录ID"],sample_id:l["模拟样本编号"],monitor_id:l["监测记录ID"],case_id:t.cases[k].id,patient_id:t.cases[k].patient_id,collection_date:l["采样日期"],test_date:l["检测日期"],test_result:l["模拟检测结果"]}});
  add("contacts",1800,i=>({id:id("CONTACT",i),source_case_id:id("C",i%2600),contact_token:id("CONTACTPERSON",i),contact_date:day(t.cases[i%2600].registered_date,1)}));
  add("secondary_contacts",1400,i=>({id:id("SECOND",i),upstream_contact_id:id("CONTACT",i),source_case_id:t.contacts[i].source_case_id,contact_token:id("SECONDARYPERSON",i),contact_date:day(t.contacts[i].contact_date,1)}));
  add("investigations",1400,i=>({id:id("FLOW",i),case_id:id("C",i),event_id:t.cases[i].event_id,status:i<1100?"COMPLETED":"IN_PROGRESS",date:day(t.cases[i].registered_date,2)}));
  add("investigation_completed",1100,i=>({id:id("FLOWDONE",i),investigation_id:t.investigations[i].id,case_id:t.investigations[i].case_id,date:day(t.investigations[i].date,1)}));
  add("information_collection",1400,i=>({id:id("INFO",i),investigation_id:t.investigations[i].id,case_id:t.investigations[i].case_id,date:t.investigations[i].date}));
  add("cooperation_tasks",300,i=>({id:id("TASK",i),task_no:id("TASKNO",i),task_name:id("TASKNAME",i),region:i<200?"LOCAL":"EXTERNAL"}));
  add("cooperation_cases",800,i=>{const c=t.cases[i];const task=t.cooperation_tasks[i<650?i%200:200+i%100];return {id:id("COOP",i),case_id:c.id,case_no:c.case_no,patient_id:c.patient_id,identity_token:c.identity_token,primary_task_id:task.id,task_name:task.task_name}});
  function assignment(p,i,k,task){const c=t.cooperation_cases[k];return {id:id(p,i),cooperation_case_id:c.id,case_id:c.case_id,case_no:c.case_no,patient_id:c.patient_id,identity_token:c.identity_token,task_id:task.id,task_name:task.task_name,region:task.region}}
  add("local_assignments",650,i=>assignment("LOCAL",i,i,t.cooperation_tasks[i%200]));
  add("external_assignments",300,i=>assignment("EXT",i,500+i,t.cooperation_tasks[200+(500+i)%100]));
  add("cooperation_investigations",700,i=>{const c=t.cooperation_cases[i];return {id:id("COOPFLOW",i),cooperation_case_id:c.id,case_id:c.case_id,task_id:c.primary_task_id,task_name:c.task_name,identity_token:c.identity_token}});
  add("transfers",600,i=>({id:id("TRANSFER",i),case_id:t.cases[i].id,case_no:t.cases[i].case_no,departed_date:day(t.cases[i].registered_date,1),arrived_date:day(t.cases[i].registered_date,1)}));
  add("emergency_plans",120,i=>({id:id("PLAN",i),event_id:t.events[i].id,event_no:t.events[i].event_no,event_name:t.events[i].display_name,version:1}));
  add("materials",200,i=>({id:id("MAT",i),material_code:id("MATCODE",i),material_name:id("MATERIAL",i),specification:`DEMO-SPEC-${i%10+1}`,unit:"DEMO_UNIT"}));
  add("inventory",260,i=>{const m=t.materials[i%200];return {id:id("LOT",i),material_id:m.id,material_code:m.material_code,material_name:m.material_name,specification:m.specification,unit:m.unit,warehouse_id:`DEMO-WH-${i%5+1}`,batch_no:id("BATCH",i),opening_qty:20,closing_qty:20}});
  for(const [table,lines,tag] of [["inbound_orders","inbound_lines","IN"],["outbound_orders","outbound_lines","OUT"]]){
    add(lines,300,i=>{const lot=t.inventory[i%260];return {id:id(tag+"LINE",i),order_id:id(tag,i),lot_id:lot.id,material_id:lot.material_id,material_code:lot.material_code,warehouse_id:lot.warehouse_id,batch_no:lot.batch_no,unit:lot.unit,qty:tag==="IN"?5+i%5:2+i%3,posted_date:day(tag==="IN"?"2025-01-01":"2025-02-01",Math.floor(i/10))}});
    add(table,300,i=>({id:id(tag,i),posted_date:t[lines][i].posted_date,status:"POSTED_DEMO",details_json:JSON.stringify([t[lines][i]])}));
  }
  const delta=new Map(t.inventory.map(x=>[x.id,x.opening_qty]));
  for(const r of t.inbound_lines)delta.set(r.lot_id,delta.get(r.lot_id)+r.qty);
  for(const r of t.outbound_lines)delta.set(r.lot_id,delta.get(r.lot_id)-r.qty);
  for(const r of t.inventory)r.closing_qty=delta.get(r.id);
  add("teams",60,i=>({id:id("TEAM",i),team_no:id("TEAMNO",i),team_name:id("TEAMNAME",i)}));
  add("members",320,i=>({id:id("MEM",i),person_token:id("STAFF",i),display_name:id("MEMBER",i),team_id:id("TEAM",i%60)}));
  add("memberships",320,i=>({id:id("MEMSHIP",i),member_id:t.members[i].id,team_id:t.members[i].team_id,start_date:"2024-01-01",end_date:""}));
  add("certificates_experience",200,i=>({id:id("CERTREC",i),member_id:t.members[i].id,person_token:t.members[i].person_token,certificate_details_json:JSON.stringify([{certificate_id:id("CERT",i),type:"DEMO_TRAINING_ONLY",issued_date:"2025-01-01",expires_date:"2027-01-01",data_class:mark}]),experience_details_json:JSON.stringify([{experience_id:id("EXP",i),activity:"DEMO_EXERCISE_ONLY",start_date:"2025-02-01",end_date:"2025-02-02",data_class:mark}])}));
  add("chronic_archive_links",3000,i=>({id:id("CHRONICLINK",i),archive_id:`WG05-01-${String(i+1).padStart(4,"0")}`,source_subject_code:`DEMO-SUBJECT-${String(i+1).padStart(4,"0")}`,chronic_person_token:id("CHRONICPERSON",i)}));
  const ranked=Array.from({length:1000},(_,i)=>({i,score:((i<500?i:i+1000)*37+13)%101})).sort((a,b)=>b.score-a.score||a.i-b.i).slice(0,800);
  const interventions=new Map(ranked.map((r,i)=>[r.i,i]));
  add("risk_chain",1000,i=>({id:id("RISKLINK",i),monitor_id:wgid("M",i<500?i:i+1000),assessment_id:wgid("A",i),risk_id:wgid("R",i),intervention_id:interventions.has(i)?wgid("I",interventions.get(i)):"",effect_id:interventions.has(i)?wgid("E",interventions.get(i)):"",status:interventions.has(i)?"INTERVENTION_AND_EFFECT":"NOT_SELECTED_IN_DEMO"}));
  return t;
}
function verify(t,mon,lab){
  const expected={patients:3000,events:450,cases:3000,screening:250,confirmed:700,lab_case_links:3000,contacts:1800,secondary_contacts:1400,investigations:1400,investigation_completed:1100,information_collection:1400,cooperation_tasks:300,cooperation_cases:800,local_assignments:650,external_assignments:300,cooperation_investigations:700,transfers:600,emergency_plans:120,materials:200,inventory:260,inbound_orders:300,inbound_lines:300,outbound_orders:300,outbound_lines:300,teams:60,members:320,memberships:320,certificates_experience:200,chronic_archive_links:3000,risk_chain:1000};
  const must=(x,m)=>{if(!x)throw Error(m)}, index={},global=new Set(), checks={};
  const val=(x)=>typeof x==="string"&&x.length>0;
  const date=x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
  must(Object.keys(t).length===Object.keys(expected).length,"unexpected table");
  for(const [k,n] of Object.entries(expected)){must(Array.isArray(t[k])&&t[k].length===n,k+" count");index[k]=new Map();for(const r of t[k]){must(/^DEMO-[A-Z]+-\d{5}$/.test(r.id)&&!global.has(r.id)&&r.data_class==="SYNTHETIC_DEMO_ONLY",k+" identity/isolation");global.add(r.id);index[k].set(r.id,r)}}
  const ref=(k,id)=>{const r=index[k].get(id);must(r,k+" orphan");return r};
  const unique=(rows,key)=>must(rows.every(r=>val(r[key]))&&new Set(rows.map(r=>r[key])).size===rows.length,"duplicate or empty "+key);
  const eq=(a,b,fields)=>fields.every(k=>a[k]===b[k]);
  const mark=(k,n)=>checks[k]={status:"OFFLINE_PASS",checked:n,violations:0};
  const monitors=new Map(mon.map(r=>[r["记录ID"],r])), labs=new Map(lab.map(r=>[r["记录ID"],r]));
  must(monitors.size===3000&&labs.size===3000,"WG04 identity");
  unique(t.patients,"identity_token");unique(t.patients,"source_object_id");unique(t.cases,"case_no");unique(t.cases,"patient_id");unique(t.cases,"monitor_id");
  must(t.cases.filter(r=>r.cohort==="LEGACY_REPLACEMENT").length===2600&&t.patients.filter(r=>r.cohort==="LEGACY_REPLACEMENT").length===2600,"legacy counts");
  for(const c of t.cases){const p=ref("patients",c.patient_id),m=monitors.get(c.monitor_id);must(m&&p.source_object_id===m["模拟对象编号"]&&c.identity_token===p.identity_token&&c.registered_date===m["监测日期"]&&date(c.registered_date)&&c.cohort===p.cohort,"case identity or monitoring date");ref("events",c.event_id)}
  mark("09-01",3000);
  const labFor=new Map();unique(t.lab_case_links,"lab_id");unique(t.lab_case_links,"sample_id");unique(t.lab_case_links,"case_id");
  for(const x of t.lab_case_links){const l=labs.get(x.lab_id),c=ref("cases",x.case_id);must(l&&c.monitor_id===x.monitor_id&&c.patient_id===x.patient_id&&x.monitor_id===l["监测记录ID"]&&x.sample_id===l["模拟样本编号"]&&x.test_result===l["模拟检测结果"]&&x.collection_date===l["采样日期"]&&x.test_date===l["检测日期"]&&date(x.collection_date)&&date(x.test_date)&&x.collection_date>=c.registered_date&&x.test_date>=x.collection_date,"lab source/case linkage");labFor.set(c.id,x)}
  mark("09-08",3000);
  for(const k of ["screening","confirmed"]){unique(t[k],"case_id");for(const r of t[k]){const c=ref("cases",r.case_id),l=labFor.get(c.id);must(eq(r,c,["case_no","patient_id","identity_token"])&&l&&r.lab_id===l.lab_id&&l.test_result==="模拟阳性"&&date(r.date)&&r.date>=l.test_date&&c.cohort==="LEGACY_REPLACEMENT","screen/confirmed identity or lab");if(k==="confirmed")must(c.status==="CONFIRMED","confirmed status");}}
  const confirmed=new Map(t.confirmed.map(r=>[r.case_id,r]));for(const r of t.screening){must(confirmed.has(r.case_id)&&confirmed.get(r.case_id).date>=r.date,"screen confirmation sequence")}
  mark("09-02",250);mark("09-03",700);
  unique(t.contacts,"contact_token");unique(t.secondary_contacts,"contact_token");for(const r of t.contacts){const c=ref("cases",r.source_case_id);must(date(r.contact_date)&&r.contact_date>=c.registered_date&&r.contact_token!==c.identity_token,"contact date or identity")}
  for(const r of t.secondary_contacts){const p=ref("contacts",r.upstream_contact_id);must(r.source_case_id===p.source_case_id&&date(r.contact_date)&&r.contact_date>=p.contact_date&&r.contact_token!==p.contact_token,"secondary contact lineage")}
  mark("09-04",3200);
  for(const r of t.investigations){const c=ref("cases",r.case_id);must(c.event_id===r.event_id&&date(r.date)&&r.date>=c.registered_date&&["COMPLETED","IN_PROGRESS"].includes(r.status),"investigation relation")}
  unique(t.investigation_completed,"investigation_id");unique(t.information_collection,"investigation_id");
  for(const r of t.investigation_completed){const f=ref("investigations",r.investigation_id);must(r.case_id===f.case_id&&f.status==="COMPLETED"&&date(r.date)&&r.date>=f.date,"completed flow")}
  for(const r of t.information_collection){const f=ref("investigations",r.investigation_id);must(r.case_id===f.case_id&&r.date===f.date,"information flow")}
  must(t.investigations.filter(r=>r.status==="COMPLETED").length===t.investigation_completed.length,"completed count");mark("09-05",3900);
  unique(t.cooperation_tasks,"task_no");unique(t.cooperation_tasks,"task_name");unique(t.cooperation_cases,"case_id");
  for(const r of t.cooperation_cases){const c=ref("cases",r.case_id),task=ref("cooperation_tasks",r.primary_task_id);must(eq(r,c,["case_no","patient_id","identity_token"])&&r.task_name===task.task_name,"cooperation case mismatch")}
  const pairs=new Set(),assignmentCoverage=new Set();
  for(const [k,region] of [["local_assignments","LOCAL"],["external_assignments","EXTERNAL"]]){unique(t[k],"cooperation_case_id");for(const r of t[k]){const c=ref("cooperation_cases",r.cooperation_case_id),task=ref("cooperation_tasks",r.task_id),key=JSON.stringify([r.cooperation_case_id,r.task_id]);must(!pairs.has(key)&&eq(r,c,["case_id","case_no","patient_id","identity_token"])&&r.task_name===task.task_name&&r.region===region&&task.region===region,"assignment identity/task mismatch");pairs.add(key);assignmentCoverage.add(c.id)}}
  must(assignmentCoverage.size===800,"cooperation coverage");
  for(const c of t.cooperation_cases)must(pairs.has(JSON.stringify([c.id,c.primary_task_id])),"primary task missing assignment");
  unique(t.cooperation_investigations,"cooperation_case_id");for(const r of t.cooperation_investigations){const c=ref("cooperation_cases",r.cooperation_case_id),task=ref("cooperation_tasks",r.task_id);must(eq(r,c,["case_id","identity_token"])&&r.task_id===c.primary_task_id&&r.task_name===task.task_name,"cooperation investigation mismatch")}
  mark("09-06",2450);
  for(const r of t.transfers){const c=ref("cases",r.case_id);must(r.case_no===c.case_no&&date(r.departed_date)&&date(r.arrived_date)&&r.departed_date>=c.registered_date&&r.arrived_date>=r.departed_date,"transfer mismatch")}mark("09-07",600);
  unique(t.events,"event_no");for(const r of t.emergency_plans){const e=ref("events",r.event_id);must(r.event_no===e.event_no&&r.event_name===e.display_name&&Number.isInteger(r.version)&&r.version>0,"event plan mismatch")}mark("09-13",120);mark("EVENT_KEY",450);
  unique(t.materials,"material_code");unique(t.inventory,"batch_no");
  const lots=new Set(),balance=new Map();
  for(const r of t.inventory){const m=ref("materials",r.material_id),k=JSON.stringify([r.material_id,r.warehouse_id,r.batch_no]);must(!lots.has(k)&&eq(r,m,["material_code","material_name","specification","unit"])&&Number.isInteger(r.opening_qty)&&r.opening_qty>=0&&Number.isInteger(r.closing_qty)&&r.closing_qty>=0,"inventory master/balance");lots.add(k);balance.set(r.id,r.opening_qty)}
  mark("09-09",260);
  const postings=[];
  for(const [heads,lines,sign] of [["inbound_orders","inbound_lines",1],["outbound_orders","outbound_lines",-1]]){
    const groups=new Map();for(const r of t[lines]){const h=ref(heads,r.order_id),lot=ref("inventory",r.lot_id);must(h.status==="POSTED_DEMO"&&r.posted_date===h.posted_date&&date(r.posted_date)&&eq(r,lot,["material_id","material_code","warehouse_id","batch_no","unit"])&&Number.isInteger(r.qty)&&r.qty>0,"posting relation");if(!groups.has(h.id))groups.set(h.id,[]);groups.get(h.id).push(r);postings.push({r,sign})}
    for(const h of t[heads]){const parsed=JSON.parse(h.details_json),actual=groups.get(h.id);must(Array.isArray(parsed)&&parsed.length>0&&actual&&JSON.stringify(parsed)===JSON.stringify(actual),"order JSON detail mismatch")}
  }
  postings.sort((a,b)=>a.r.posted_date.localeCompare(b.r.posted_date)||b.sign-a.sign);for(const {r,sign} of postings){const n=balance.get(r.lot_id)+sign*r.qty;must(n>=0,"negative running balance");balance.set(r.lot_id,n)}
  for(const r of t.inventory)must(balance.get(r.id)===r.closing_qty,"inventory ledger mismatch");mark("09-10",600);
  unique(t.teams,"team_no");unique(t.members,"person_token");unique(t.memberships,"member_id");for(const r of t.members){ref("teams",r.team_id)}
  for(const r of t.memberships){const m=ref("members",r.member_id);ref("teams",r.team_id);must(m.team_id===r.team_id&&date(r.start_date)&&(!r.end_date||date(r.end_date)&&r.end_date>=r.start_date),"member team mismatch")}must(new Set(t.memberships.map(r=>r.team_id)).size===60,"team coverage");mark("09-11",320);
  unique(t.certificates_experience,"member_id");const nested=new Set();for(const r of t.certificates_experience){const m=ref("members",r.member_id);must(r.person_token===m.person_token,"certificate identity");for(const [col,key,from,to,tag] of [["certificate_details_json","certificate_id","issued_date","expires_date","DEMO_TRAINING_ONLY"],["experience_details_json","experience_id","start_date","end_date","DEMO_EXERCISE_ONLY"]]){const a=JSON.parse(r[col]);must(Array.isArray(a)&&a.length>0,"empty certificate details");for(const x of a){must(/^DEMO-(CERT|EXP)-\d{5}$/.test(x[key])&&!nested.has(x[key])&&x.data_class==="SYNTHETIC_DEMO_ONLY"&&(x.type||x.activity)===tag&&date(x[from])&&date(x[to])&&x[to]>=x[from],"certificate/experience detail");nested.add(x[key])}}}mark("09-12",200);
  unique(t.chronic_archive_links,"archive_id");unique(t.chronic_archive_links,"source_subject_code");unique(t.chronic_archive_links,"chronic_person_token");
  unique(t.risk_chain,"assessment_id");unique(t.risk_chain,"risk_id");must(t.risk_chain.filter(r=>r.status==="INTERVENTION_AND_EFFECT").length===800,"risk intervention count");for(const r of t.risk_chain)must((r.status==="INTERVENTION_AND_EFFECT"&&val(r.intervention_id)&&val(r.effect_id))||(r.status==="NOT_SELECTED_IN_DEMO"&&r.intervention_id===""&&r.effect_id===""),"risk chain shape");
  return {scope:"OFFLINE_SYNTHETIC_ONLY",counts:expected,total:Object.values(expected).reduce((a,b)=>a+b,0),checks,live_acceptance:"BLOCKED",production_import:false};
}
function serialize(rows){
  const columns=Object.keys(rows[0]);if(rows.some(r=>Object.keys(r).join("|")!==columns.join("|")))throw Error("row shape");
  const values=rows.map(r=>columns.map(k=>r[k]));const esc=x=>'"'+String(x).replace(/"/g,'""')+'"';
  return {csv:"\uFEFF"+[columns,...values].map(r=>r.map(esc).join(",")).join("\n")+"\n",json:JSON.stringify({columns,rows:values})+"\n"};
}
function negativeControls(t,mon,lab){
  const cases=[
    ["screen identity",x=>x.screening[0].identity_token=x.patients[1].identity_token],
    ["confirmed identity",x=>x.confirmed[0].case_no="DEMO-FAKE-00001"],
    ["cooperation task",x=>x.local_assignments[0].task_id="DEMO-FAKE-00001"],
    ["cooperation identity",x=>x.external_assignments[0].patient_id="DEMO-FAKE-00001"],
    ["cooperation flow",x=>x.cooperation_investigations[0].task_id="DEMO-FAKE-00001"],
    ["inventory code",x=>x.inventory[0].material_code="DEMO-FAKE-00001"],
    ["malformed posting detail",x=>x.inbound_orders[0].details_json="not JSON"],
    ["unbalanced inventory",x=>x.inventory[0].closing_qty++],
    ["member team",x=>x.memberships[0].team_id=x.teams[1].id],
    ["certificate owner",x=>x.certificates_experience[0].member_id="DEMO-FAKE-00001"],
    ["certificate detail",x=>x.certificates_experience[0].certificate_details_json="[]"],
    ["event key",x=>x.events[1].event_no=x.events[0].event_no],
    ["event plan",x=>x.emergency_plans[0].event_id=x.events[1].id],
    ["lab link",x=>x.lab_case_links[0].case_id=x.cases[1].id],
    ["secondary orphan",x=>x.secondary_contacts[0].upstream_contact_id="DEMO-FAKE-00001"],
    ["production marker",x=>x.patients[0].data_class="REAL"],
    ["risk orphan shape",x=>x.risk_chain.find(y=>y.status==="INTERVENTION_AND_EFFECT").effect_id=""],
    ["missing chronic archive",x=>x.chronic_archive_links.pop()]
  ];
  return cases.map(([name,mutate])=>{const x=JSON.parse(JSON.stringify(t));mutate(x);let rejected=false;try{verify(x,mon,lab)}catch{rejected=true}if(!rejected)throw Error("negative accepted "+name);return {name,rejected}});
}
function verifySpecial(t,chronic,risk){
  const must=(x,m)=>{if(!x)throw Error(m)},idx=(rows,key)=>{const m=new Map(rows.map(x=>[x[key],x]));must(m.size===rows.length&&rows.every(r=>r[key]),"special unique "+key);return m};
  const archive=idx(chronic.archive,"id"),inc=idx(chronic.incidence,"id");
  must(archive.size===3000&&inc.size===2000&&chronic.prevalence.length===3000&&chronic.factors.length===3000&&chronic.submissions.length===1000,"chronic counts");
  const bridge=idx(t.chronic_archive_links,"archive_id");
  for(const a of archive.values()){const x=bridge.get(a.id);must(x&&x.source_subject_code===a.subject_code&&a.data_class==="SYNTHETIC_DEMO_ONLY","chronic archive subject mismatch")}
  for(const [rows,dateKey] of [[chronic.incidence,"onset_date"],[chronic.prevalence,"snapshot_date"],[chronic.factors,null],[chronic.submissions,"submitted_date"]]){
    idx(rows,"id");for(const r of rows){const a=archive.get(r.archive_id);must(a&&bridge.has(r.archive_id)&&r.data_class==="SYNTHETIC_DEMO_ONLY","chronic orphan");if(r.org_code)must(r.org_code===a.org_code,"chronic organization");if(r.disease_group)must(r.disease_group===a.disease_group,"chronic disease");if(dateKey&&r[dateKey])must(Number.isFinite(Date.parse(r[dateKey])),"chronic date");if(r.incidence_id){const i=inc.get(r.incidence_id);must(i&&i.archive_id===r.archive_id,"chronic submission incidence")}}
  }
  const d=risk.data,m=idx(d.monitor,"id"),a=idx(d.assessment,"id"),r=idx(d.risk,"id"),i=idx(d.intervention,"id"),e=idx(d.effect,"id"),seenI=new Set(),seenE=new Set();
  must(m.size===2000&&a.size===1000&&r.size===1000&&i.size===800&&e.size===800,"WG06 counts");
  for(const x of t.risk_chain){const M=m.get(x.monitor_id),A=a.get(x.assessment_id),R=r.get(x.risk_id);must(M&&A&&R&&A.monitor_id===M.id&&R.assessment_id===A.id&&A.date>=M.date&&R.date>=A.date,"WG06 assessment/risk mismatch");
    if(x.status==="INTERVENTION_AND_EFFECT"){const I=i.get(x.intervention_id),E=e.get(x.effect_id);must(I&&E&&I.risk_id===R.id&&E.intervention_id===I.id&&I.date>=R.date&&E.date>=I.date&&!seenI.has(I.id)&&!seenE.has(E.id),"WG06 intervention/effect mismatch");seenI.add(I.id);seenE.add(E.id)}}
  must(seenI.size===800&&seenE.size===800,"WG06 coverage");
  return {"09-14":{status:"OFFLINE_PASS",checked:3000+2000+3000+3000+1000,violations:0},"09-15":{status:"OFFLINE_PASS",checked:1000+1000+800+800,violations:0}};
}
const here=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(here,"../..");
const p04=path.join(repo,"演示数据/WG04_传染病监测与预警_仅演示/CSV");
const p05=path.join(repo,"演示数据/WG05_慢性病监测_仅演示/CSV");
const read=p=>parseCsv(fs.readFileSync(p,"utf8"));
const mon=read(path.join(p04,"04-01_传染病监测记录.csv")),lab=read(path.join(p04,"04-07_实验室检测记录.csv"));
const expected=build(mon,lab);
if(process.argv.length>3||(process.argv[2]&&process.argv[2]!=="--generate"&&process.argv[2]!=="--verify"))throw Error("usage: node repair.mjs [--verify|--generate]");
if(process.argv[2]==="--generate"){for(const k of ["CSV","JSON"])fs.mkdirSync(path.join(here,k),{recursive:true});for(const [k,v] of Object.entries(expected)){const s=serialize(v);fs.writeFileSync(path.join(here,"CSV",k+".csv"),s.csv);fs.writeFileSync(path.join(here,"JSON",k+".json"),s.json)}}
const actual={};
for(const dir of ["CSV","JSON"]){const ext=dir==="CSV"?".csv":".json",names=fs.readdirSync(path.join(here,dir)).sort(),want=Object.keys(expected).map(k=>k+ext).sort();if(JSON.stringify(names)!==JSON.stringify(want))throw Error("unexpected/missing "+dir+" files")}
for(const [k,v] of Object.entries(expected)){const csv=fs.readFileSync(path.join(here,"CSV",k+".csv"),"utf8"),json=fs.readFileSync(path.join(here,"JSON",k+".json"),"utf8"),j=JSON.parse(json),s=serialize(v);if(csv!==s.csv||json!==s.json)throw Error("committed data differs from canonical generator: "+k);const decoded=parseCsv(csv);if(JSON.stringify(decoded)!==JSON.stringify(j.rows.map(r=>Object.fromEntries(j.columns.map((c,i)=>[c,String(r[i])])))))throw Error("CSV/JSON mismatch "+k);actual[k]=j.rows.map(r=>Object.fromEntries(j.columns.map((c,i)=>[c,r[i]])))}
const receipt=verify(actual,mon,lab);
const chronic={archive:read(path.join(p05,"05-01_慢性病监测档案.csv")),incidence:read(path.join(p05,"05-02_慢性病发病记录.csv")),prevalence:read(path.join(p05,"05-03_慢性病患病记录.csv")),factors:read(path.join(p05,"05-04_慢性病危险因素记录.csv")),submissions:read(path.join(p05,"05-06_医疗机构上报记录.csv"))};
const risk=generateRisk();verifyRisk(risk);Object.assign(receipt.checks,verifySpecial(actual,chronic,risk));
const controls=negativeControls(actual,mon,lab);
const extra=[["chronic wrong subject",x=>x.chronic_archive_links[0].source_subject_code="DEMO-INVALID"],["risk incorrect stable ID",x=>x.risk_chain[0].assessment_id="WG06-DEMO-A-99999"],["risk incorrect effect link",x=>x.risk_chain.find(r=>r.effect_id).effect_id="WG06-DEMO-E-99999"]];
for(const [name,mutate] of extra){const x=JSON.parse(JSON.stringify(actual));mutate(x);let rejected=false;try{verifySpecial(x,chronic,risk)}catch{rejected=true}if(!rejected)throw Error("negative accepted "+name);controls.push({name,rejected})}
receipt.negative_controls=controls;receipt.passed=Object.keys(receipt.checks).length===16&&Object.values(receipt.checks).every(x=>x.status==="OFFLINE_PASS"&&x.violations===0);
console.log(JSON.stringify(receipt,null,2));if(!receipt.passed)process.exitCode=1;
