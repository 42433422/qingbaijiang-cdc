import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MODULES = [
  {
    "id": "02-01",
    "name": "应急预案管理",
    "target": 120,
    "model": "623540675450843141",
    "table": "ei_emergency_equipment",
    "kind": "plan"
  },
  {
    "id": "02-02",
    "name": "初筛阳性名单",
    "target": 250,
    "model": "592707529339895365",
    "table": "ei_case_entry",
    "kind": "case"
  },
  {
    "id": "02-03",
    "name": "密接名单",
    "target": 1800,
    "model": "598779784629062725",
    "table": "ei_case_entry",
    "kind": "case"
  },
  {
    "id": "02-04",
    "name": "次密名单",
    "target": 1400,
    "model": "592705665202454085",
    "table": "ei_case_entry",
    "kind": "case"
  },
  {
    "id": "02-05",
    "name": "确诊名单",
    "target": 700,
    "model": "598781758413999237",
    "table": "ei_case_entry",
    "kind": "case"
  },
  {
    "id": "02-06",
    "name": "本区协查",
    "target": 650,
    "model": "593819659736780485",
    "table": "ei_case_entry",
    "kind": "assist"
  },
  {
    "id": "02-07",
    "name": "外区协查",
    "target": 300,
    "model": "593821002576760517",
    "table": "ei_case_entry",
    "kind": "assist"
  },
  {
    "id": "02-08",
    "name": "用户反馈",
    "target": 400,
    "model": "803535880642889477",
    "table": "mt803536236462475013",
    "kind": "feedback"
  }
];

export function parseCsv(input) {
  const s=input.replace(/^\uFEFF/,""); let rows=[],row=[],cell="",quoted=false,closed=false;
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(quoted){if(c==='"'){if(s[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;continue;}
    if(c==='"'){if(cell!==""||closed)throw Error("invalid CSV quoting");quoted=true;continue;}
    if(c===","||c==="\n"||c==="\r"){row.push(cell);cell="";closed=false;if(c!==","){if(c==="\r"&&s[i+1]==="\n")i++;rows.push(row);row=[];}continue;}
    if(closed)throw Error("invalid CSV after quote");cell+=c;
  }
  if(quoted)throw Error("unterminated CSV quote");
  if(row.length||cell!==""||closed){row.push(cell);rows.push(row);}
  if(!rows.length)throw Error("empty CSV");
  const header=rows.shift();
  if(new Set(header).size!==header.length)throw Error("duplicate CSV header");
  if(rows.some(r=>r.length!==header.length))throw Error("inconsistent CSV column count");
  return {header,rows:rows.map(r=>Object.fromEntries(header.map((h,i)=>[h,r[i]])))};
}

export function inspectSource(m,csv,t,generated,historical,imports){
  const {header,rows}=parseCsv(csv), errors=[], warnings=[], fields=t.字段;
  if(t.模型ID!==m.model||t.菜单名!==m.name||!Array.isArray(fields)||!fields.some(f=>f.表名===m.table))throw Error("template identity mismatch");
  const labels=new Map(), mapping=[];
  for(const f of fields){
    const n=(labels.get(f.标签)||0)+1;labels.set(f.标签,n);
    const column=n===1?f.标签:f.标签+"_"+n;
    mapping.push({column,field:f.字段名,type:f.组件类型,table:f.表名,required:f.必填===true,relationModel:f.关联模型ID||null,relationDisplay:f.关联显示字段||null});
    if(!header.includes(column))errors.push("missing column: "+column);
    if(f.必填===true){const empty=rows.filter(r=>!(r[column]||"").trim()).length;if(empty)warnings.push({code:"REQUIRED_EMPTY",field:f.字段名,count:empty});}
    if(f.组件类型==="uploadFile"||f.组件类型==="roleSelect"||f.组件类型==="relationForm"||f.组件类型==="table"){
      warnings.push({code:"VERIFY_PLATFORM_VALUE",field:f.字段名,type:f.组件类型,nonempty:rows.filter(r=>(r[column]||"").trim()).length});
    }
  }
  const ids=rows.map(r=>(r.ID||"").trim()), unique=new Set(ids);
  if(!header.includes("ID")||ids.includes("")||unique.size!==ids.length)errors.push("source ID missing or duplicated");
  if(rows.length!==m.target||generated?.条数!==m.target)errors.push("source or manifest count mismatch");
  if(new Set(mapping.map(x=>x.field)).size!==mapping.length)errors.push("duplicate vmodel");
  const expected=new Set(["ID",...mapping.map(x=>x.column)]);
  if(header.some(h=>!expected.has(h)))errors.push("unmapped CSV column");
  const previous=historical?.实际;
  const imported=imports?.成功;
  return {ids,caseKeys:m.table==="ei_case_entry"?rows.map(r=>(r["病例编号"]||"").trim()):[],public:{id:m.id,menu:m.name,target:m.target,modelId:m.model,table:m.table,sourceRows:rows.length,sourceErrors:errors,sourceWarnings:warnings,fieldMapping:mapping,historicalVisible:Number.isInteger(previous)?previous:null,historicalWriteSuccess:Number.isInteger(imported)?imported:null}};
}

export function verifyEvidence(modules,sources,evidence){
  const result={status:"not_provided",eligibleForClose:false,errors:[],modules:[]};
  if(evidence==null){result.modules=modules.map(m=>({id:m.id,verifiedVisible:0,persistedHidden:0,confirmedMissing:0,unknown:m.target,unverifiedTarget:m.target}));return result;}
  result.status="submitted_not_independently_verified";
  const errors=result.errors, nonempty=v=>typeof v==="string"&&v.trim().length>0;
  if(evidence.version!==1||evidence.environment!=="demo"||evidence.complete!==true||!nonempty(evidence.batch)||!nonempty(evidence.sourceRevision)||!/^[0-9a-f]{40}$/.test(evidence.sourceRevision))errors.push("invalid evidence scope");
  const observed=Date.parse(evidence.observedAt);
  if(typeof evidence.observedAt!=="string"||!Number.isFinite(observed)||observed>Date.now()+300000)errors.push("invalid observation timestamp");
  if(!Array.isArray(evidence.modules)){errors.push("missing evidence modules");return result;}
  const entries=new Map();
  for(const item of evidence.modules){if(!item||typeof item!=="object"||entries.has(item.id)||!modules.some(m=>m.id===item.id)){errors.push("unknown or duplicate module evidence");continue;}entries.set(item.id,item);}
  const recordRefs=new Set();
  for(let i=0;i<modules.length;i++){
    const m=modules[i], item=entries.get(m.id), source=sources[i], expected=new Set(source.ids);
    const summary={id:m.id,verifiedVisible:0,persistedHidden:0,confirmedMissing:0,unknown:m.target,unverifiedTarget:m.target};
    result.modules.push(summary);
    if(!item||item.modelId!==m.model||!Array.isArray(item.records)||item.complete!==true||!["storageRef","listRef","statsRef","identityRef","mappingRef","filterRef"].every(k=>nonempty(item[k]))){errors.push(m.id+": incomplete or mismatched evidence");continue;}
    const seen=new Set();let observedVisible=0;
    for(const r of item.records){
      if(!r||typeof r!=="object"||!expected.has(r.sourceId)||seen.has(r.sourceId)){errors.push(m.id+": unknown or duplicate source identity");continue;}
      seen.add(r.sourceId);
      if(typeof r.persisted!=="boolean"||typeof r.visible!=="boolean"||(r.visible&&!r.persisted)){errors.push(m.id+": invalid record state");continue;}
      if(r.persisted){
        if(!nonempty(r.recordRef)){errors.push(m.id+": missing stable record reference");continue;}
        const key=m.table+":"+r.recordRef;
        if(recordRefs.has(key)){errors.push(m.id+": shared-table record counted twice");continue;}
        recordRefs.add(key);
      }else if(r.recordRef!=null){errors.push(m.id+": missing row cannot have record reference");continue;}
      summary.unknown--;
      if(r.visible){summary.verifiedVisible++;observedVisible++;}
      else if(r.persisted)summary.persistedHidden++;
      else summary.confirmedMissing++;
    }
    if(seen.size!==expected.size||summary.unknown!==0)errors.push(m.id+": incomplete source identity reconciliation");
    if(!Number.isInteger(item.listCount)||!Number.isInteger(item.statsCount)||item.listCount!==observedVisible||item.statsCount!==observedVisible)errors.push(m.id+": list/statistics totals disagree with matched identities");
    summary.unverifiedTarget=m.target-summary.verifiedVisible;
  }
  result.eligibleForClose=errors.length===0&&sources.every(s=>s.public.sourceErrors.length===0)&&result.modules.length===modules.length&&result.modules.every(m=>m.unverifiedTarget===0);
  return result;
}

export function buildReport(modules,inputs,evidence){
  const sources=modules.map(m=>inspectSource(m,inputs.csv[m.name],inputs.templates[m.name],inputs.generated.清单.find(x=>x.菜单名===m.name),inputs.historical.明细.find(x=>x.菜单===m.name),inputs.imports.结果.find(x=>x.菜单===m.name)));
  const seen=new Set(), duplicateKeys=new Set();let blankKeys=0;
  for(const s of sources)for(const key of s.caseKeys){if(!key){blankKeys++;continue;}if(seen.has(key))duplicateKeys.add(key);seen.add(key);}
  const verification=verifyEvidence(modules,sources,evidence);
  return {scope:"group02 demo data only",readOnly:true,sourceTarget:modules.reduce((n,m)=>n+m.target,0),sourceRows:sources.reduce((n,s)=>n+s.public.sourceRows,0),historicalObservedAt:inputs.historical.核验时间||null,historicalVisible:sources.every(s=>s.public.historicalVisible!==null)?sources.reduce((n,s)=>n+s.public.historicalVisible,0):null,historicalWriteSuccess:sources.every(s=>s.public.historicalWriteSuccess!==null)?sources.reduce((n,s)=>n+s.public.historicalWriteSuccess,0):null,sharedCaseKeyDiagnostics:{duplicateDistinctKeys:duplicateKeys.size,blankKeys},modules:sources.map(s=>s.public),verification};
}

export function main(argv=process.argv.slice(2)) {
  if(argv.length>2 || (argv.length && argv[0]!=='--evidence') || (argv.length===1)) throw Error('usage: node scripts/group02_audit.mjs [--evidence LOCAL_JSON]');
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../演示数据');
  const read=p=>fs.readFileSync(path.join(root,p),'utf8');
  const json=p=>JSON.parse(read(p));
  const inputs={csv:{},templates:{},generated:json('_生成清单.json'),historical:json('_入库核验报告.json'),imports:json('_导入结果_v2.json')};
  for(const m of MODULES){inputs.csv[m.name]=read(m.name+'.csv');inputs.templates[m.name]=json('数据模板/'+m.name+'.json');}
  const evidence=argv.length?JSON.parse(fs.readFileSync(argv[1],'utf8')):null;
  const report=buildReport(MODULES,inputs,evidence);
  console.log(JSON.stringify(report,null,2));
  return report.verification.eligibleForClose?0:2;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{process.exitCode=main();}catch{console.error('group02 audit failed: invalid input or unreadable source; no data written');process.exitCode=1;}
}
