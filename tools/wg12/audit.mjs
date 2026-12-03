// WG12 offline, read-only acceptance audit. Node.js >= 18, no dependencies.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
function parseCSV(input) {
  const s=input.replace(/^\uFEFF/,""); const rows=[]; let row=[],cell="",quoted=false,closed=false;
  const field=()=>{row.push(cell);cell="";closed=false};
  const line=()=>{field();rows.push(row);row=[]};
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(quoted){if(c==='"'){if(s[i+1]==='"'){cell+='"';i++}else{quoted=false;closed=true}}else cell+=c;continue}
    if(c===","){field();continue}
    if(c==="\n"||c==="\r"){if(c==="\r"&&s[i+1]==="\n")i++;line();continue}
    if(closed)throw Error("invalid characters after closing CSV quote");
    if(c==='"'){if(cell!=="")throw Error("invalid CSV quote");quoted=true;continue}
    cell+=c;
  }
  if(quoted)throw Error("unclosed CSV quote");
  if(row.length||cell.length||closed)line();
  const header=rows.shift();if(!header||header.some(x=>!x.trim())||new Set(header).size!==header.length)throw Error("missing or ambiguous CSV header");
  if(rows.some(r=>r.length!==header.length))throw Error("CSV row width mismatch");
  return {header,rows};
}

function blank(v){return v==null||["","null","undefined","[]","{}"].includes(String(v).trim().toLowerCase())}

function safeName(v){return typeof v==="string"&&v.length>0&&!/[\/\\\u0000]/.test(v)&&v!=="."&&v!==".."}

function scanMenu(name,template,csv){
  const {header,rows}=parseCSV(csv); const index=new Map(header.map((h,i)=>[h,i]));
  const fields=template.字段;if(!Array.isArray(fields)||template.菜单名!==name||!template.模型ID)throw Error("invalid template");
  const required=fields.filter(f=>f.必填===true).map(f=>{
    const i=index.get(f.标签);return {field:f.字段名,label:f.标签,columnPresent:i!==undefined,missing:i===undefined?rows.length:rows.filter(r=>blank(r[i])).length};
  });
  const idIndex=index.get("ID"),seen=new Set(),payloads=new Set();let duplicateIds=0,blankIds=0,duplicatePayloadCandidates=0,identityFormatCandidates=0;
  const businessIndexes=header.map((h,i)=>[h,i]).filter(([h])=>!["ID","创建时间","创建用户","修改时间","修改用户"].includes(h)).map(([,i])=>i);
  const identityIndexes=header.map((h,i)=>[h,i]).filter(([h])=>/证件号码|身份证|电话号码|手机号码|联系电话|手机号/.test(h)).map(([,i])=>i);
  for(const r of rows){
    if(idIndex!==undefined){const v=r[idIndex].trim();if(blank(v))blankIds++;else if(seen.has(v))duplicateIds++;else seen.add(v)}
    if(businessIndexes.length){const k=JSON.stringify(businessIndexes.map(i=>r[i]));if(payloads.has(k))duplicatePayloadCandidates++;else payloads.add(k)}
    if(identityIndexes.some(i=>/^(?:\d{17}[\dXx]|1[3-9]\d{9})$/.test(r[i].trim())))identityFormatCandidates++;
  }
  return {name,model:String(template.模型ID),template,header,rows,index,metrics:{count:rows.length,required,missingIdColumn:idIndex===undefined,blankIds,duplicateIds,duplicatePayloadCandidates,identityFormatCandidates}};
}

function relationCandidates(entry,all){
  return entry.template.字段.filter(f=>f.组件类型==="relationForm"||f.关联模型ID).map(f=>{
    const sources=all.filter(x=>x.model===String(f.关联模型ID));const source=sources.length===1?sources[0]:null;
    const targetFields=source?.template.字段.filter(x=>x.字段名===f.关联显示字段)||[];
    const si=entry.index.get(f.标签),ti=targetFields.length===1?source.index.get(targetFields[0].标签):undefined;
    if(!source||si===undefined||ti===undefined)return {field:f.字段名,targetModel:f.关联模型ID,status:"UNRESOLVED_MAPPING"};
    const values=new Set(source.rows.map(r=>r[ti].trim()).filter(v=>!blank(v)));
    const populated=entry.rows.filter(r=>!blank(r[si]));const unmatched=populated.filter(r=>!values.has(r[si].trim())).length;
    return {field:f.字段名,targetModel:f.关联模型ID,status:"DISPLAY_ONLY",populated:populated.length,unmatchedCandidates:unmatched};
  });
}

async function audit(read,digest){
  const root="演示数据/";const manifest=JSON.parse(await read(root+"_生成清单.json")),historical=JSON.parse(await read(root+"_入库核验报告.json")),templates=JSON.parse(await read(root+"数据模板/_模板汇总.json"));
  const names=manifest.清单.map(x=>x.菜单名);const h=historical.明细;const t=templates.模板.map(x=>x.菜单名);
  if(names.some(n=>!safeName(n))||new Set(names).size!==names.length)throw Error("invalid manifest menu names");
  const sameSet=(a,b)=>a.length===b.length&&new Set(b).size===b.length&&a.every(x=>b.includes(x));
  if(!sameSet(names,h.map(x=>x.菜单))||!sameSet(names,t))throw Error("menu inventories do not match");
  const number=n=>Number.isSafeInteger(n)&&n>=0;
  if(manifest.清单.some(x=>!number(x.条数))||h.some(x=>!number(x.目标)||!number(x.实际)))throw Error("invalid baseline counts");
  const byName=new Map(h.map(x=>[x.菜单,x]));
  const inventory=[];const entries=[];const failures=[];
  for(const m of manifest.清单){
    const n=m.菜单名;
    try{
      if(m.CSV文件!==n+".csv"||m.JSON文件!==n+".json")throw Error("unexpected manifest path");
      const p=root+n+".csv",q=root+"数据模板/"+n+".json";
      const csv=await read(p),raw=await read(q);const template=JSON.parse(raw);
      const item=scanMenu(n,template,csv);entries.push(item);
      inventory.push({menu:n,csv:p,csvSha256:await digest(csv),template:q,templateSha256:await digest(raw)});
    }catch(e){failures.push({menu:n,error:"CSV_OR_TEMPLATE_UNREADABLE_OR_INVALID"});}
  }
  const rows=manifest.清单.map(m=>{
    const n=m.菜单名,b=byName.get(n),e=entries.find(x=>x.name===n);
    return {menu:n,target:m.条数,historicalTarget:b.目标,historicalActual:b.实际,historicalDifference:b.实际-m.条数,historicalShortfall:Math.max(m.条数-b.实际,0),historicalExcess:Math.max(b.实际-m.条数,0),offline:e?{...e.metrics,countDifference:e.metrics.count-m.条数,relations:relationCandidates(e,entries)}:null};
  });
  const sum=k=>rows.reduce((s,r)=>s+r[k],0);
  const totals={target:sum("target"),historicalActual:sum("historicalActual"),historicalShortfall:sum("historicalShortfall"),historicalExcess:sum("historicalExcess"),empty:rows.filter(r=>r.historicalActual===0).length,partial:rows.filter(r=>r.historicalActual>0&&r.historicalActual<r.target).length,atOrAbove:rows.filter(r=>r.historicalActual>=r.target).length,offlineScanned:entries.length,offlineCount:entries.reduce((s,e)=>s+e.metrics.count,0)};
  const baselineConsistent=manifest.文件数===names.length&&templates.总数===names.length&&manifest.总条数===totals.target&&historical.目标总条数===totals.target&&historical.服务器实际总条数===totals.historicalActual&&historical.空菜单数===totals.empty&&historical.部分菜单数===totals.partial&&historical.达标菜单数===totals.atOrAbove&&rows.every(r=>r.target===r.historicalTarget);
  const checks=[
    ["12-01","需真实数据库快照、校验和及隔离恢复演练"],
    ["12-02","文件哈希清单仅标识离线文件；需真实批次ID及按批清理演练"],
    ["12-03","格式扫描仅提示风险；需合成来源审计及脱敏验证"],
    ["12-04","需独立数据库/租户与生产报表负向测试"],
    ["12-05","需实际通知通道拦截、无外发证据"],
    ["12-06","当前仅39份历史菜单；需实时全菜单树及分页结果"],
    ["12-07","需完整启用流程列表及逐流程实例验收"],
    ["12-08","已提供离线必填字段扫描；需实时业务记录核验"],
    ["12-09","已提供离线显示值候选；需真实关联ID和底表外键核验"],
    ["12-10","已提供离线重复候选；需业务主键及底表去重核验"],
    ["12-11","需同时间窗口、同过滤口径的报表与明细对账"],
    ["12-12","仅生成离线差异报告；需全部运行时验收证据后签收"]
  ].map(([id,blocker])=>({id,status:"BLOCKED",blocker}));
  return {schema:"wg12-offline-audit-v1",status:"BLOCKED",historicalTimestamp:historical.核验时间,baselineConsistent,totals,menus:rows,inventory,failures,checks,productionWrites:0,externalNotifications:0,notice:"Offline CSV and historical counters only; no database, workflow, or alert-channel verification. Candidate counts are not confirmed defects. Never upload raw evidence containing personal data."};
}

function selfTest(){
  const assert=(x,m)=>{if(!x)throw Error(m)};
  const p=parseCSV('\uFEFFID,姓名,备注\r\n1,演示甲,"a,b"\r\n2,演示乙,"a\nb"\r\n3,演示丙,"a""b"');
  assert(p.rows.length===3&&p.rows[0][2]==="a,b"&&p.rows[1][2]==="a\nb"&&p.rows[2][2]==='a"b',"CSV escapes");
  for(const x of ['ID,ID\n1,2','ID,名称\n1','ID\n"unfinished','ID\n"x"z']){let rejected=false;try{parseCSV(x)}catch{rejected=true}assert(rejected,"bad CSV rejected")}
  const t={菜单名:"样本",模型ID:"1",字段:[{标签:"姓名",字段名:"name",必填:true},{标签:"关联",字段名:"rel",关联模型ID:"2",关联显示字段:"name",组件类型:"relationForm",必填:true},{标签:"数字",字段名:"n",必填:true},{标签:"电话号码",字段名:"phone"}]};
  const a=scanMenu("样本",t,"ID,姓名,关联,数字,电话号码\n1,演示甲,A,0,\n1,,B,0,\n2,演示甲,A,0,");
  assert(a.metrics.duplicateIds===1&&a.metrics.required[0].missing===1&&a.metrics.required[2].missing===0&&a.metrics.duplicatePayloadCandidates===1,"field and duplicate metrics");
  const b=scanMenu("字典",{菜单名:"字典",模型ID:"2",字段:[{标签:"名称",字段名:"name"}]},"ID,名称\n1,A");
  assert(relationCandidates(a,[a,b])[0].unmatchedCandidates===1,"display candidate");
  assert(relationCandidates(a,[a])[0].status==="UNRESOLVED_MAPPING","missing target fails closed");
  assert(!safeName("../x")&&safeName("病例录入"),"path checks");
  return "WG12 self-test passed (CSV, validation, duplicates, relations, paths)";
}

const args=process.argv.slice(2);
try {
  if(args.length===1&&args[0]==="--self-test") console.log(selfTest());
  else {
    if(args.some(a=>!["--audit-only"].includes(a))||args.length>1) throw Error("Usage: node tools/wg12/audit.mjs [--audit-only|--self-test]");
    const report=await audit(p=>readFile(resolve(p),"utf8"),s=>createHash("sha256").update(s,"utf8").digest("hex"));
    console.log(JSON.stringify(report,null,2));
    process.exitCode=args[0]==="--audit-only"&&report.baselineConsistent&&report.failures.length===0?0:2;
  }
} catch(e) {console.error("WG12 audit failed: "+(e instanceof SyntaxError?"invalid JSON":e.code||e.message));process.exitCode=2;}
