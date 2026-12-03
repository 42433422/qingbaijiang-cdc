// WG05 deterministic offline synthetic fixture; never a production importer.
export const specs = [
  [
    "05-01",
    "慢性病监测档案",
    3000,
    [
      "id",
      "subject_code",
      "org_code",
      "region_code",
      "disease_group",
      "onset_date",
      "registered_date",
      "status_at_cutoff",
      "data_class"
    ]
  ],
  [
    "05-02",
    "慢性病发病记录",
    2000,
    [
      "id",
      "archive_id",
      "org_code",
      "disease_group",
      "onset_date",
      "recorded_date",
      "data_class"
    ]
  ],
  [
    "05-03",
    "慢性病患病记录",
    3000,
    [
      "id",
      "archive_id",
      "org_code",
      "disease_group",
      "snapshot_date",
      "status_at_snapshot",
      "data_class"
    ]
  ],
  [
    "05-04",
    "慢性病危险因素记录",
    3000,
    [
      "id",
      "archive_id",
      "org_code",
      "assessment_date",
      "risk_factor",
      "risk_level",
      "data_class"
    ]
  ],
  [
    "05-05",
    "死因监测记录",
    500,
    [
      "id",
      "archive_id",
      "org_code",
      "death_date",
      "cause_group",
      "data_class"
    ]
  ],
  [
    "05-06",
    "医疗机构上报记录",
    1000,
    [
      "id",
      "incidence_id",
      "archive_id",
      "org_code",
      "submitted_date",
      "review_status",
      "review_date",
      "data_class"
    ]
  ],
  [
    "05-07",
    "慢病监测报告",
    120,
    [
      "id",
      "org_code",
      "period",
      "period_start",
      "period_end",
      "incidence_rows",
      "prevalence_snapshot_rows",
      "risk_rows",
      "death_rows",
      "submission_rows",
      "data_class"
    ]
  ],
  [
    "05-08",
    "填报质量管理记录",
    300,
    [
      "id",
      "submission_id",
      "org_code",
      "issue_type",
      "found_date",
      "status",
      "resolved_date",
      "data_class"
    ]
  ],
  [
    "05-09",
    "监督考核记录",
    200,
    [
      "id",
      "quality_id",
      "org_code",
      "assessment_date",
      "score",
      "finding",
      "status",
      "closed_date",
      "data_class"
    ]
  ],
  [
    "05-10",
    "跨机构业务协同记录",
    300,
    [
      "id",
      "archive_id",
      "source_org",
      "target_org",
      "request_date",
      "accepted_date",
      "closed_date",
      "status",
      "data_class"
    ]
  ]
];
function generate(specs){
  const t=Object.fromEntries(specs.map(s=>[s[0],[]])), mark="SYNTHETIC_DEMO_ONLY", cut="2026-11-30";
  const pad=(n,w=4)=>String(n).padStart(w,"0");
  const id=(g,i)=>`WG${g}-${pad(i+1)}`;
  const d=(s,n)=>new Date(Date.parse(s+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);
  const org=i=>`DEMO-ORG-${pad(i%10+1,2)}`;
  const groups=["DEMO_HYPERTENSION","DEMO_DIABETES","DEMO_RESPIRATORY","DEMO_CARDIOVASCULAR","DEMO_OTHER"];
  const risks=["DEMO_TOBACCO","DEMO_LOW_ACTIVITY","DEMO_HIGH_SALT","DEMO_OVERWEIGHT","DEMO_FAMILY_HISTORY"];
  const add=(g,row)=>t[g].push({...row,data_class:mark});
  const quarter=s=>s.slice(0,4)+"Q"+(Math.floor((Number(s.slice(5,7))-1)/3)+1);
  for(let i=0;i<3000;i++){
    const archive=id("05-01",i), o=org(i), disease=groups[Math.floor(i/10)%5];
    const onset=i<2000?d("2024-01-01",Math.floor(i/10)*5+(i%10)%5):d("2022-01-01",(i*17)%700);
    const snap=i<2000?d(onset,5):d("2024-01-01",Math.floor((i-2000)/10)*10+(i%10)%5);
    add("05-01",{id:archive,subject_code:`DEMO-SUBJECT-${pad(i+1)}`,org_code:o,region_code:`DEMO-REGION-${pad(i%5+1,2)}`,disease_group:disease,onset_date:onset,registered_date:snap,status_at_cutoff:i<500?"DECEASED":"ACTIVE"});
    if(i<2000)add("05-02",{id:id("05-02",i),archive_id:archive,org_code:o,disease_group:disease,onset_date:onset,recorded_date:d(onset,1)});
    add("05-03",{id:id("05-03",i),archive_id:archive,org_code:o,disease_group:disease,snapshot_date:snap,status_at_snapshot:"LIVING_WITH_CONDITION"});
    add("05-04",{id:id("05-04",i),archive_id:archive,org_code:o,assessment_date:snap,risk_factor:risks[(i+Math.floor(i/10))%5],risk_level:["LOW","MEDIUM","HIGH"][i%3]});
    if(i<500)add("05-05",{id:id("05-05",i),archive_id:archive,org_code:o,death_date:d(snap,15),cause_group:disease});
  }
  for(let i=0;i<1000;i++){
    const x=t["05-02"][i], submitted=d(x.recorded_date,1), reviewed=i%4!==0;
    add("05-06",{id:id("05-06",i),incidence_id:x.id,archive_id:x.archive_id,org_code:x.org_code,submitted_date:submitted,review_status:reviewed?(i%4===1?"RETURNED":"APPROVED"):"PENDING",review_date:reviewed?d(submitted,1):""});
  }
  for(let y=2024;y<=2026;y++)for(let q=1;q<=4;q++)for(let j=0;j<10;j++){
    const period=`${y}Q${q}`, start=`${y}-${pad((q-1)*3+1,2)}-01`;
    const next=q===4?`${y+1}-01-01`:`${y}-${pad(q*3+1,2)}-01`;
    const end=d(next,-1)>cut?cut:d(next,-1), o=org(j);
    const count=(g,field)=>t[g].filter(x=>x.org_code===o&&x[field]>=start&&x[field]<=end).length;
    add("05-07",{id:id("05-07",t["05-07"].length),org_code:o,period,period_start:start,period_end:end,incidence_rows:count("05-02","onset_date"),prevalence_snapshot_rows:count("05-03","snapshot_date"),risk_rows:count("05-04","assessment_date"),death_rows:count("05-05","death_date"),submission_rows:count("05-06","submitted_date")});
  }
  for(let i=0;i<300;i++){
    const r=t["05-06"][i], found=d(r.review_date||r.submitted_date,1), closed=i%3!==0;
    add("05-08",{id:id("05-08",i),submission_id:r.id,org_code:r.org_code,issue_type:["DEMO_MISSING_FIELD","DEMO_FORMAT_ERROR","DEMO_DUPLICATE_REVIEW"][i%3],found_date:found,status:closed?"RESOLVED":"OPEN",resolved_date:closed?d(found,2):""});
  }
  for(let i=0;i<200;i++){
    const q=t["05-08"][i], closed=q.status==="RESOLVED", date=d(q.found_date,1);
    add("05-09",{id:id("05-09",i),quality_id:q.id,org_code:q.org_code,assessment_date:date,score:65+i%36,finding:q.issue_type,status:closed?"CLOSED":"FOLLOW_UP",closed_date:closed?d(q.resolved_date,1):""});
  }
  for(let i=0;i<300;i++){
    const a=t["05-01"][i+500], requested=d(a.registered_date,1), state=["REQUESTED","ACCEPTED","CLOSED"][i%3];
    add("05-10",{id:id("05-10",i),archive_id:a.id,source_org:a.org_code,target_org:org(i+1),request_date:requested,accepted_date:state==="REQUESTED"?"":d(requested,1),closed_date:state==="CLOSED"?d(requested,3):"",status:state});
  }
  return t;
}

function verify(t,specs){
  const errors=[], check=(ok,label)=>{if(!ok)errors.push(label)}, cutoff="2026-11-30", marker="SYNTHETIC_DEMO_ONLY";
  const date=s=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+"T00:00:00Z"))&&new Date(Date.parse(s+"T00:00:00Z")).toISOString().slice(0,10)===s&&s<=cutoff;
  const before=(a,b)=>date(a)&&date(b)&&a<=b;
  const org=s=>typeof s==="string"&&/^DEMO-ORG-(0[1-9]|10)$/.test(s);
  const number=s=>/^\d+$/.test(String(s))&&Number.isSafeInteger(Number(s));
  const ids=new Set(), maps={};
  for(const [g,name,count,fields] of specs){
    const rows=t[g];check(Array.isArray(rows),g+" missing table");if(!Array.isArray(rows))return errors;
    check(rows.length===count,g+" count");maps[g]=new Map();
    for(const r of rows){
      check(Object.keys(r).length===fields.length&&fields.every(k=>Object.hasOwn(r,k)),g+" schema "+r.id);
      check(typeof r.id==="string"&&new RegExp("^WG"+g+"-\\d{4}$").test(r.id)&&!ids.has(r.id),g+" duplicate/invalid id "+r.id);ids.add(r.id);maps[g].set(r.id,r);
      check(r.data_class===marker,g+" demo marker "+r.id);
      for(const k of fields){if(!["review_date","resolved_date","closed_date","accepted_date"].includes(k))check(r[k]!==""&&r[k]!=null,g+" required "+k+" "+r.id);if(k.endsWith("_date")&&r[k]!=="")check(date(r[k]),g+" date "+k+" "+r.id);if(k.endsWith("_org")||k==="org_code")check(org(r[k]),g+" org "+r.id);}
    }
  }
  const archive=maps["05-01"], seen=new Set(), deathBy=new Map(t["05-05"].map(r=>[r.archive_id,r])), snapBy=new Map(t["05-03"].map(r=>[r.archive_id,r]));
  function linked(g,r,a){check(!!a,g+" orphan "+r.id);if(!a)return false;check(r.org_code===a.org_code,g+" org mismatch "+r.id);return true}
  function once(set,k,label){check(!set.has(k),label);set.add(k)}
  for(const a of archive.values()){
    once(seen,a.subject_code,"duplicate subject "+a.id);check(/^DEMO-SUBJECT-\d{4}$/.test(a.subject_code)&&/^DEMO-REGION-0[1-5]$/.test(a.region_code)&&/^DEMO_[A-Z_]+$/.test(a.disease_group),"synthetic codes "+a.id);
    check(before(a.onset_date,a.registered_date),"archive chronology "+a.id);
    check(a.status_at_cutoff===(deathBy.has(a.id)?"DECEASED":"ACTIVE"),"archive/death status "+a.id);
    check(snapBy.has(a.id),"archive missing snapshot "+a.id);
  }
  for(const g of ["05-02","05-03","05-04","05-05"]){
    const used=new Set();for(const r of t[g]){
      once(used,r.archive_id,g+" duplicate archive "+r.id);
      const a=archive.get(r.archive_id);if(!linked(g,r,a))continue;
      if(g==="05-02")check(r.disease_group===a.disease_group&&r.onset_date===a.onset_date&&before(r.onset_date,r.recorded_date)&&r.onset_date>="2024-01-01","incidence consistency "+r.id);
      if(g==="05-03")check(r.disease_group===a.disease_group&&before(a.onset_date,r.snapshot_date)&&r.status_at_snapshot==="LIVING_WITH_CONDITION"&&(!deathBy.has(a.id)||r.snapshot_date<deathBy.get(a.id).death_date),"prevalence consistency "+r.id);
      if(g==="05-04")check(before(a.onset_date,r.assessment_date)&&(!deathBy.has(a.id)||r.assessment_date<deathBy.get(a.id).death_date)&&/^DEMO_[A-Z_]+$/.test(r.risk_factor)&&["LOW","MEDIUM","HIGH"].includes(r.risk_level),"risk consistency "+r.id);
      if(g==="05-05")check(r.cause_group===a.disease_group&&snapBy.has(a.id)&&before(a.registered_date,r.death_date)&&snapBy.get(a.id).snapshot_date<r.death_date,"death consistency "+r.id);
    }
  }
  const submitted=new Set();
  for(const r of t["05-06"]){
    const x=maps["05-02"].get(r.incidence_id);once(submitted,r.incidence_id,"duplicate submission "+r.id);
    if(linked("05-06",r,x))check(r.archive_id===x.archive_id&&before(x.recorded_date,r.submitted_date),"submission consistency "+r.id);
    check(r.review_status==="PENDING"?r.review_date==="":["APPROVED","RETURNED"].includes(r.review_status)&&before(r.submitted_date,r.review_date),"submission review state "+r.id);
  }
  const metrics=[["05-02","onset_date","incidence_rows"],["05-03","snapshot_date","prevalence_snapshot_rows"],["05-04","assessment_date","risk_rows"],["05-05","death_date","death_rows"],["05-06","submitted_date","submission_rows"]];
  const periods=new Set();
  for(const r of t["05-07"]){
    once(periods,r.org_code+"/"+r.period,"duplicate report "+r.id);
    const m=/^(202[456])Q([1-4])$/.exec(r.period);
    if(!m){check(false,"report period "+r.id);continue}
    const y=Number(m[1]),q=Number(m[2]),p=n=>String(n).padStart(2,"0");
    const start=`${y}-${p((q-1)*3+1)}-01`,end0=new Date(Date.UTC(y,q*3,0)).toISOString().slice(0,10),end=end0>cutoff?cutoff:end0;
    check(r.period_start===start&&r.period_end===end,"report boundaries "+r.id);
    for(const [g,f,key] of metrics){
      const actual=t[g].filter(x=>x.org_code===r.org_code&&x[f]>=start&&x[f]<=end).length;
      check(number(r[key])&&Number(r[key])===actual,"report count "+key+" "+r.id);
    }
  }
  for(const [g,f,k] of metrics)check(t["05-07"].reduce((n,r)=>n+Number(r[k]),0)===t[g].length,"report global reconciliation "+g);
  const quality=new Set();
  for(const r of t["05-08"]){
    const x=maps["05-06"].get(r.submission_id);once(quality,r.submission_id,"duplicate quality "+r.id);
    if(linked("05-08",r,x))check(before(x.review_date||x.submitted_date,r.found_date),"quality chronology "+r.id);
    check(r.status==="OPEN"?r.resolved_date==="":r.status==="RESOLVED"&&before(r.found_date,r.resolved_date),"quality state "+r.id);
  }
  const supervision=new Set();
  for(const r of t["05-09"]){
    const x=maps["05-08"].get(r.quality_id);once(supervision,r.quality_id,"duplicate supervision "+r.id);
    check(number(r.score)&&Number(r.score)<=100,"supervision score "+r.id);
    if(linked("05-09",r,x)){
      check(before(x.found_date,r.assessment_date)&&r.finding===x.issue_type,"supervision linkage "+r.id);
      check(r.status==="FOLLOW_UP"?r.closed_date===""&&x.status==="OPEN":r.status==="CLOSED"&&x.status==="RESOLVED"&&before(x.resolved_date,r.closed_date)&&before(r.assessment_date,r.closed_date),"supervision state "+r.id);
    }
  }
  const collab=new Set();
  for(const r of t["05-10"]){
    const a=archive.get(r.archive_id);once(collab,r.archive_id,"duplicate collaboration "+r.id);
    check(!!a&&r.source_org===a.org_code&&r.target_org!==r.source_org&&before(a.registered_date,r.request_date)&&(!deathBy.has(r.archive_id)||r.request_date<deathBy.get(r.archive_id).death_date),"collaboration linkage "+r.id);
    check(r.status==="REQUESTED"?r.accepted_date===""&&r.closed_date==="":r.status==="ACCEPTED"?before(r.request_date,r.accepted_date)&&r.closed_date==="":r.status==="CLOSED"&&before(r.request_date,r.accepted_date)&&before(r.accepted_date,r.closed_date),"collaboration state "+r.id);
  }
  return errors;
}

function csv(rows,fields){
  const value=v=>{let s=String(v??"");if(/[,\r\n"]/.test(s))throw new Error("unexpected CSV delimiter");return s};
  return "\uFEFF"+fields.join(",")+"\n"+rows.map(r=>fields.map(k=>value(r[k])).join(",")).join("\n")+"\n";
}

function parseCsv(content,fields){
  const lines=content.replace(/^\uFEFF/,"").split("\n");if(lines.pop()!==""||lines.shift()!==fields.join(","))throw new Error("CSV header/termination invalid");
  return lines.map(line=>{const vals=line.split(",");if(vals.length!==fields.length)throw new Error("CSV width mismatch");return Object.fromEntries(fields.map((k,i)=>[k,vals[i]]))});
}

function negativeControls(t,specs){
  const cases=[
    ["duplicate id",x=>x["05-01"][1].id=x["05-01"][0].id],
    ["orphan archive",x=>x["05-02"][0].archive_id="NOT-FOUND"],
    ["missing marker",x=>x["05-03"][0].data_class="REAL"],
    ["invalid date",x=>x["05-04"][0].assessment_date="2026-02-30"],
    ["death chronology",x=>x["05-05"][0].death_date="2020-01-01"],
    ["submission org mismatch",x=>x["05-06"][0].org_code="DEMO-ORG-10"],
    ["report count drift",x=>x["05-07"][0].incidence_rows=99999],
    ["quality false closure",x=>x["05-08"][0].status="RESOLVED"],
    ["supervision invalid score",x=>x["05-09"][0].score=101],
    ["collaboration self transfer",x=>x["05-10"][0].target_org=x["05-10"][0].source_org],
    ["row loss",x=>x["05-10"].pop()]
  ];
  return cases.map(([name,mutate])=>{const copy=JSON.parse(JSON.stringify(t));mutate(copy);const e=verify(copy,specs);return {name,rejected:e.length>0,first_error:e[0]??null}});
}
export {generate,verify,csv,parseCsv,negativeControls};
