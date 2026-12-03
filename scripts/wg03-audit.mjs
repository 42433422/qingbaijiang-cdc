#!/usr/bin/env node
// Read-only audit: never write data or print individual record values.
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
export const tasks=[
 ['03-01','病例类型','病例类型','dictionary','565833103998714309',8,7],
 ['03-02','协查任务方式','协查方式','dictionary','595522221179475205',6,5],
 ['03-03','接触方式','接触方式','dictionary','588270640872610181',10,5],
 ['03-04','发现方式','发现方式','dictionary','588264864347117893',8,4],
 ['03-05','开展流调','病例编号','shared_case','597807911908934021',1400,691],
 ['03-06','协查病例流调','病例编号','shared_case','598046539994104261',700,335],
 ['03-07','信息采集','病例编号','shared_case','808226228967311109',1400,691],
 ['03-08','人员证书及经历库','人员姓名','person','806886706786600709',200,1]
].map(([id,name,key,kind,model,target,previous])=>({id,name,key,kind,model,target,previous}));
export function parseCSV(input){
 const s=input.replace(/^\uFEFF/,'');const rows=[];let row=[],cell='',mode=0;
 function field(){row.push(cell);cell='';mode=0;}
 function record(){field();rows.push(row);row=[];}
 for(let i=0;i<s.length;i++){
  const c=s[i];
  if(mode===1){if(c==='"'){if(s[i+1]==='"'){cell+='"';i++;}else mode=2;}else cell+=c;continue;}
  if(c===','){field();continue;}
  if(c==='\n'||c==='\r'){if(c==='\r'&&s[i+1]==='\n')i++;record();continue;}
  if(mode===2)throw Error('invalid character after quoted field');
  if(c==='"'){if(cell.length)throw Error('unexpected quote');mode=1;}else cell+=c;
 }
 if(mode===1)throw Error('unterminated quoted field');
 if(row.length||cell.length||mode===2)record();
 const header=rows.shift();
 if(!header||header.some(k=>!k.trim())||new Set(header).size!==header.length)throw Error('invalid CSV header');
 if(rows.some(r=>r.length!==header.length))throw Error('CSV column count mismatch');
 return {header,rows:rows.map(r=>Object.fromEntries(header.map((h,i)=>[h,r[i]])))};
}
export function keyStats(rows,key){
 const values=rows.map(r=>String(r[key]??'').trim()),set=new Set(values.filter(Boolean));
 const nonempty=values.filter(Boolean).length;
 return {set,nonempty,distinct:set.size,duplicates:nonempty-set.size,blank:values.length-nonempty};
}
function intersect(a,b){let n=0;for(const v of a)if(b.has(v))n++;return n;}
export function audit(scope,historical,manifest,inputs,observed=null){
 const report=historical.明细,listing=manifest.清单;
 if(!Array.isArray(report)||!Array.isArray(listing))throw Error('invalid historical artifacts');
 const items=[],shared=[];
 for(const t of scope){
  const h=report.filter(r=>r.菜单===t.name),m=listing.filter(r=>r.菜单名===t.name);
  if(h.length!==1||m.length!==1||h[0].目标!==t.target||h[0].实际!==t.previous||m[0].条数!==t.target)throw Error(t.id+': baseline changed');
  const {template,source,personJSON}=inputs[t.name];
  if(template.菜单名!==t.name||template.模型ID!==t.model||!Array.isArray(template.字段))throw Error(t.id+': template identity mismatch');
  const {header,rows}=parseCSV(source),stats=keyStats(rows,t.key),blockers=[];
  const expected=['ID',...template.字段.map(f=>f.标签)];
  if(expected.some(k=>!header.includes(k))||header.some(k=>!expected.includes(k)))blockers.push('TEMPLATE_COLUMNS_MISMATCH');
  if(rows.length!==t.target)blockers.push('SOURCE_COUNT_MISMATCH');
  if(stats.blank)blockers.push('EMPTY_MATCH_KEY');
  if(stats.duplicates)blockers.push(t.kind==='person'?'AMBIGUOUS_PERSON_DISPLAY_NAME':'DUPLICATE_MATCH_KEY');
  const missing=template.字段.filter(f=>f.必填&&rows.some(r=>!String(r[f.标签]??'').trim())).map(f=>f.字段名);
  if(missing.length)blockers.push('REQUIRED_FIELD_MISSING');
  const tables=[...new Set(template.字段.map(f=>f.表名).filter(Boolean))];
  const row={id:t.id,menu:t.name,model_id:t.model,kind:t.kind,table_names:tables,target:t.target,historical_visible:t.previous,historical_gap:t.target-t.previous,source_rows:rows.length,distinct_match_keys:stats.distinct,duplicate_match_keys:stats.duplicates,blank_match_keys:stats.blank,missing_required_fields:missing,blockers,export_reconciliation:null,closure:'NOT_VERIFIED'};
  if(t.kind==='dictionary'&&stats.distinct<t.target)blockers.push('APPROVED_DISTINCT_DICTIONARY_VALUES_REQUIRED');
  if(t.kind==='shared_case'){
   blockers.push('SHARED_TABLE_VIEW_AND_WRITE_CONTRACT_REQUIRED');
   if(!tables.includes('ei_case_entry'))blockers.push('SHARED_TABLE_MAPPING_CHANGED');
   shared.push({name:t.name,keys:stats.set});
  }
  if(t.kind==='person'){
   blockers.push('AUTHORIZED_USER_ID_MAPPING_REQUIRED','VERIFIED_CHILD_TABLE_SCHEMA_REQUIRED');
   const data=personJSON?.数据;
   if(!Array.isArray(data)||data.length!==t.target)blockers.push('PERSON_JSON_COUNT_MISMATCH');
   else{
    row.child_table_fields=template.字段.filter(f=>f.组件类型==='table').map(f=>({field:f.字段名,non_array_rows:data.filter(r=>!Array.isArray(r[f.字段名])).length}));
    if(row.child_table_fields.some(f=>f.non_array_rows))blockers.push('CHILD_TABLE_PAYLOAD_NOT_ARRAY');
   }
  }
  if(observed&&Object.hasOwn(observed,t.name)){
   const o=parseCSV(observed[t.name]),os=keyStats(o.rows,t.key);
   const exp={visible_rows:o.rows.length,count_gap:Math.max(0,t.target-o.rows.length),over_target:Math.max(0,o.rows.length-t.target),matching_keys:null,missing_source_keys:null,unexpected_export_keys:null,duplicate_keys:null,blank_keys:null};
   if(t.kind!=='person'&&o.header.includes(t.key)){
    exp.matching_keys=intersect(stats.set,os.set);exp.missing_source_keys=stats.set.size-exp.matching_keys;exp.unexpected_export_keys=os.set.size-exp.matching_keys;exp.duplicate_keys=os.duplicates;exp.blank_keys=os.blank;
   }else blockers.push(t.kind==='person'?'PERSON_DISPLAY_NAME_NOT_A_STABLE_ID':'EXPORT_MATCH_KEY_MISSING');
   if(exp.count_gap)blockers.push('EXPORT_COUNT_BELOW_TARGET');
   if(exp.over_target)blockers.push('EXPORT_COUNT_ABOVE_TARGET');
   if(exp.missing_source_keys||exp.unexpected_export_keys||exp.duplicate_keys||exp.blank_keys)blockers.push('EXPORT_KEY_RECONCILIATION_FAILED');
   row.export_reconciliation=exp;
   blockers.push('EXPORT_PROVENANCE_AND_LIVE_RECEIPT_REQUIRED');
  }else blockers.push('CURRENT_VISIBLE_EXPORT_REQUIRED');
  items.push(row);
 }
 const overlaps=[];
 for(let i=0;i<shared.length;i++)for(let j=i+1;j<shared.length;j++)overlaps.push({menus:[shared[i].name,shared[j].name],shared_case_numbers:intersect(shared[i].keys,shared[j].keys)});
 return {scope:'WG03',mode:'READ_ONLY',historical_verified_at:historical.核验时间,source_class:'REPOSITORY_DEMO_DATA',live_status:'NOT_QUERIED',totals:{target:items.reduce((s,r)=>s+r.target,0),historical_visible:items.reduce((s,r)=>s+r.historical_visible,0),historical_gap:items.reduce((s,r)=>s+r.historical_gap,0),source_rows:items.reduce((s,r)=>s+r.source_rows,0),closed_tasks:0},items,shared_case_overlaps:overlaps};
}
export function loadAndAudit(root,exportDir=null){
 const dir=join(root,'演示数据'),read=p=>readFileSync(p,'utf8'),json=p=>JSON.parse(read(p));
 const historical=json(join(dir,'_入库核验报告.json')),manifest=json(join(dir,'_生成清单.json'));
 const inputs=Object.fromEntries(tasks.map(t=>[t.name,{template:json(join(dir,'数据模板',t.name+'.json')),source:read(join(dir,t.name+'.csv')),personJSON:t.kind==='person'?json(join(dir,'模拟数据JSON',t.name+'.json')):null}]));
 const observed=exportDir?Object.fromEntries(tasks.map(t=>[t.name,read(join(exportDir,t.name+'.csv'))])):null;
 return audit(tasks,historical,manifest,inputs,observed);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  let root=fileURLToPath(new URL('..',import.meta.url)),exportDir=null;
  const args=process.argv.slice(2);
  for(let i=0;i<args.length;i++){const flag=args[i];if(!['--root','--export-dir'].includes(flag)||!args[i+1]||args[i+1].startsWith('--'))throw Error('invalid arguments');if(flag==='--root')root=resolve(args[++i]);else exportDir=resolve(args[++i]);}
  const result=loadAndAudit(root,exportDir);
  console.log(JSON.stringify(result,null,2));
  process.exitCode=result.items.some(r=>r.closure!=='VERIFIED')?2:0;
 }catch(e){console.error('WG03 audit failed; check input, format and baseline (no row values logged).');process.exitCode=1;}
}
