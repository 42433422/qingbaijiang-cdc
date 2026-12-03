// WG09 read-only offline CSV auditor. Never writes source files or emits row identifiers.
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
function parseCsv(input) {
  const s=input.replace(/^\uFEFF/,'');
  const records=[];let row=[],value='',state=0;
  function field(){row.push(value);value='';state=0}
  function record(){field();if(row.length!==1||row[0]!=='')records.push(row);row=[]}
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(state===1){if(c==='"'){if(s[i+1]==='"'){value+='"';i++}else state=2}else value+=c;continue}
    if(c===','){field();continue}
    if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;record();continue}
    if(state===2)throw Error('invalid characters after quoted field');
    if(c==='"'){if(value!=='')throw Error('quote in unquoted field');state=1;continue}
    value+=c;
  }
  if(state===1)throw Error('unclosed quoted field');
  if(row.length||value!==''||state===2)record();
  if(!records.length)throw Error('no header');
  const columns=records.shift().map(v=>v.trim());
  if(columns.some(v=>!v)||new Set(columns).size!==columns.length)throw Error('missing/duplicate column');
  if(records.some(r=>r.length!==columns.length))throw Error('inconsistent column count');
  return {columns,rows:records.map(r=>Object.fromEntries(columns.map((k,i)=>[k,r[i].trim()])))};
}
function inspectLink(data,child,parent,key,parentKey=key,compare=[]) {
  const name=child+' -> '+parent+' ('+key+' -> '+parentKey+')';
  const c=data[child],p=data[parent];
  if(!c||!p||!c.rows.length||!p.rows.length||![key,...compare.map(x=>x[0])].every(k=>c.columns.includes(k))||![parentKey,...compare.map(x=>x[1])].every(k=>p.columns.includes(k)))return {name,status:'BLOCKED',reason:'missing/empty table or required field'};
  const index=new Map();
  for(const r of p.rows){const k=r[parentKey];if(k){if(!index.has(k))index.set(k,[]);index.get(k).push(r)}}
  const counts={rows:c.rows.length,parentRows:p.rows.length,blank:0,missing:0,ambiguous:0,mismatch:0,matched:0};
  for(const r of c.rows){const k=r[key],a=index.get(k)||[];if(!k)counts.blank++;else if(!a.length)counts.missing++;else if(a.length>1)counts.ambiguous++;else if(compare.some(([x,y])=>!r[x]||!a[0][y]||r[x]!==a[0][y]))counts.mismatch++;else counts.matched++}
  return {name,status:counts.matched===counts.rows?'PASS':'FAIL',...counts};
}
function inspectRows(data,table,fields,name,predicate) {
  const t=data[table];
  if(!t||!t.rows.length||!fields.every(k=>t.columns.includes(k)))return {name,status:'BLOCKED',reason:'missing/empty table or required field'};
  const violations=t.rows.reduce((sum,r)=>sum+(!predicate(r)?1:0),0);
  return {name,status:violations?'FAIL':'PASS',rows:t.rows.length,violations};
}
function audit(data){
  const link=(...args)=>inspectLink(data,...args);
  const rows=(...args)=>inspectRows(data,...args);
  const rule=(id,title,checks,blockers=[])=>({id,title,status:checks.some(c=>c.status==='FAIL')?'FAIL':blockers.length||checks.some(c=>c.status==='BLOCKED')||!checks.length?'BLOCKED':'PASS',checks,blockers});
  const nonnegative=s=>/^\d+(\.\d+)?$/.test(s)&&Number.isFinite(Number(s));
  const hasTime=s=>!!s&&/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s)&&Number.isFinite(Date.parse(s));
  const transferJoin=()=>{
    const c=data['转运管理'],p=data['病例录入'];
    if(!c||!p||!c.rows.length||!p.rows.length||!['病例编号','病例id'].every(k=>c.columns.includes(k))||!['病例编号','ID'].every(k=>p.columns.includes(k)))return {name:'转运的病例id与病例编号同指一行',status:'BLOCKED'};
    const byId=new Map();for(const r of p.rows){if(r.ID){if(!byId.has(r.ID))byId.set(r.ID,[]);byId.get(r.ID).push(r)}}
    return rows('转运管理',['病例编号','病例id'],'转运的病例id与病例编号同指一行',r=>{const a=byId.get(r['病例id'])||[];return !!r['病例编号']&&a.length===1&&a[0]['病例编号']===r['病例编号']});
  };
  const rules=[
    rule('09-01','病人与病例',[link('病例录入','病人基础信息','证件号码')]),
    rule('09-02','病例与初筛',[link('初筛阳性名单','病例录入','病例编号','病例编号',[['证件号码','证件号码']])]),
    rule('09-03','病例与确诊',[link('确诊名单','病例录入','病例编号','病例编号',[['证件号码','证件号码']])],['需确诊记录与病例当前/历史诊断状态字典及诊断日期，不能以当前分类替代历史诊断']),
    rule('09-04','病例与密接、次密',[link('密接名单','病例录入','病例编号'),link('次密名单','病例录入','病例编号')],['需源病例ID、联系人ID、接触关系、接触时间和次密的上游密接ID；联系人不是源病例本人，不比较两者证件号码']),
    rule('09-05','病例与流调',[link('开展流调','病例录入','病例编号'),link('开展流调','事件管理','事件id','ID',[['事件名称','事件名称']]),link('流调完成情况','病例录入','病例编号')],['需流程节点、状态历史与病例归属的独立回执']),
    rule('09-06','病例与协查',[link('协查病例录入','协查任务','协查任务名称'),link('本区协查','协查任务','协查任务名称'),link('外区协查','协查任务','协查任务名称'),link('本区协查','协查病例录入','病例编号','病例编号',[['证件号码','证件号码']]),link('外区协查','协查病例录入','病例编号','病例编号',[['证件号码','证件号码']]),link('协查病例流调','协查病例录入','病例编号'),link('协查病例流调','协查任务','协查任务id','ID',[['协查任务名称','协查任务名称']])],['需确认本区/外区/协查病例录入共享底表的范围及稳定任务ID；名称仅用于诊断']),
    rule('09-07','病例与转运',[link('转运管理','病例录入','病例编号'),link('转运管理','病例录入','病例id','ID'),transferJoin(),rows('转运管理',['转运时间','转运状态'],'转运日期可解析且状态非空',r=>hasTime(r['转运时间'])&&!!r['转运状态'])],['需业务认可的状态迁移及登记、出发、到达时间顺序']),
    rule('09-08','病例与实验室检测',[],['基线未见实验室检测记录CSV；需要病例ID、样本ID、检测项目、检测结果、审核和更正历史']),
    rule('09-09','物资档案与库存',[link('应急物资库','物资基础档案表','物资编号','物资编号',[['物资名称','物资名称'],['规格型号','规格型号'],['计量单位','计量单位']])]),
    rule('09-10','物资出入库与库存',[rows('应急物资库',['可用数量','在途数量','剩余数量'],'库存数量非负且可解析',r=>['可用数量','在途数量','剩余数量'].every(k=>nonnegative(r[k])))],['需实际入/出库明细的物资ID、批次、仓库、数量、过账状态及期初余额；不把物资明细摘要当逐行流水']),
    rule('09-11','应急队伍与人员',[],['现有队伍和队员CSV无队伍成员关系字段；需队伍ID、人员ID及有效归属时间']),
    rule('09-12','人员与证书',[],['需稳定人员ID、证书ID、证书类型、有效期与人员范围；姓名及证书管理摘要不能作为唯一关系依据']),
    rule('09-13','应急事件与预案',[link('应急预案管理','事件管理','事件名称')],['需稳定事件ID、预案版本、处置流程实例及节点回执；名称仅用于诊断']),
    rule('09-14','慢病档案与监测',[],['基线未见慢病档案/监测CSV；需档案ID、监测记录ID、上报机构、时间和业务状态']),
    rule('09-15','风险评估与干预',[link('健康风险等级结果','健康风险评估记录','评估ID','评估ID'),link('健康干预措施记录','健康风险评估记录','评估ID','评估ID'),link('干预效果评估记录','健康干预措施记录','干预ID','干预ID'),rows('健康风险评估记录',['评估日期'],'评估日期有效',r=>hasTime(r['评估日期'])),rows('健康干预措施记录',['干预日期'],'干预日期有效',r=>hasTime(r['干预日期']))],['需权威评估/干预/效果关联键、评估先于干预先于效果、风险等级及实际状态；独立合成数据不得替代平台回执'])
  ];
  return {scope:'offline demo CSV only; never production acceptance',rules,passed:rules.filter(r=>r.status==='PASS').length,failed:rules.filter(r=>r.status==='FAIL').length,blocked:rules.filter(r=>r.status==='BLOCKED').length};
}
function selfTest(){
  let n=0;const assert=(cond,msg)=>{if(!cond)throw Error('self-test: '+msg);n++};
  const p=parseCsv('\uFEFFID,姓名,证件号码\r\n1,"甲,乙",D1\r\n2,"甲""乙\n续",D2\r\n');
  assert(p.rows.length===2&&p.rows[0]['姓名']==='甲,乙'&&p.rows[1]['姓名']==='甲"乙\n续','BOM/CRLF/multiline/quote');
  for(const bad of ['ID,ID\n1,2','ID,A\n1','ID,A\n1,"x','ID,A\n1,"x"bad']){let rejected=false;try{parseCsv(bad)}catch{rejected=true}assert(rejected,'reject malformed CSV')}
  const d={p:parseCsv('ID,证件号码\n1,D1\n2,D2\n2,D3'),c:parseCsv('ID,证件号码\n1,D1\n1,D2\n2,D2\n3,D3\n,D4')};
  const r=inspectLink(d,'c','p','ID','ID',[['证件号码','证件号码']]);
  assert(r.matched===1&&r.mismatch===1&&r.ambiguous===1&&r.missing===1&&r.blank===1&&r.status==='FAIL','negative cases classified separately');
  assert(inspectLink(d,'missing','p','ID').status==='BLOCKED','missing table blocked');
  assert(inspectLink({...d,c:parseCsv('ID,证件号码\n')},'c','p','ID').status==='BLOCKED','empty table blocked');
  assert(inspectLink({...d,c:parseCsv('ID,证件号码\n1,D1')},'c','p','ID','ID',[['证件号码','证件号码']]).status==='PASS','unique same identity');
  assert(inspectRows(d,'c',['unknown'],'missing field',()=>true).status==='BLOCKED','missing field');
  assert(inspectRows(d,'c',['ID'],'nonblank',r=>!!r.ID).violations===1,'row violation');
  const blank=audit({});assert(blank.rules.length===15&&blank.passed===0&&blank.blocked===15,'all fifteen fail closed when evidence absent');
  const linked=audit({'病例录入':parseCsv('ID,病例编号,证件号码\nA,C1,D1\nB,C2,D2'),'病人基础信息':parseCsv('证件号码\nD1\nD2'),'初筛阳性名单':parseCsv('病例编号,证件号码\nC1,D2'),'转运管理':parseCsv('病例id,病例编号,转运时间,转运状态\nA,C2,2026-01-02,待转运')});
  assert(linked.rules[0].status==='PASS'&&linked.rules[1].status==='FAIL','patient and screening separate');
  assert(linked.rules[6].checks[2].status==='FAIL','two valid but inconsistent transfer references');
  assert(blank.rules[14].id==='09-15'&&blank.rules[14].status==='BLOCKED','risk intervention evidence required');
  assert(!JSON.stringify(linked).includes('D1')&&!JSON.stringify(linked).includes('D2'),'no row identifiers in report');
  return n;
}
const tables=['病人基础信息','病例录入','初筛阳性名单','确诊名单','密接名单','次密名单','开展流调','流调完成情况','协查病例录入','协查任务','本区协查','外区协查','协查病例流调','转运管理','物资基础档案表','应急物资库','应急物资入库单','应急物资出库单','应急队伍','应急队员信息表','人员证书及经历库','资质管理','事件管理','应急预案管理','健康风险评估记录','健康风险等级结果','健康干预措施记录','干预效果评估记录'];
const args=process.argv.slice(2);
if(args.length===1&&args[0]==='--self-test'){console.log(JSON.stringify({selfTestsPassed:selfTest()}))}
else{
  let dir=fileURLToPath(new URL('../',import.meta.url)),reportOnly=false;
  for(let i=0;i<args.length;i++){if(args[i]==='--report-only')reportOnly=true;else if(args[i]==='--data-dir'&&args[i+1]&&!args[i+1].startsWith('--'))dir=resolve(args[++i]);else throw Error('usage: node audit.mjs [--data-dir DIR] [--report-only] | --self-test')}
  const data={},inputErrors=[];
  for(const name of tables){const path=resolve(dir,name+'.csv');if(!existsSync(path))continue;try{data[name]=parseCsv(readFileSync(path,'utf8'))}catch{inputErrors.push(name)}}
  const result={...audit(data),inputErrors};console.log(JSON.stringify(result,null,2));
  if(inputErrors.length||(!reportOnly&&(result.failed||result.blocked)))process.exitCode=2;
}
