import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {parseCSV,keyStats,loadAndAudit,audit} from './wg03-audit.mjs';
const root=fileURLToPath(new URL('..',import.meta.url));
test('BOM, CRLF, escaped quotes and quoted newline',()=>{
 const x=parseCSV('\uFEFFid,name\r\n1,"a,b"\r\n2,"a""b"\r\n3,"x\ny"\r\n');
 assert.deepEqual(x.rows.map(r=>r.name),['a,b','a"b','x\ny']);
});
test('malformed CSV fails closed',()=>{
 for(const x of ['a,b\n1','a,a\n1,2','a\n"x','a\n"x"z'])assert.throws(()=>parseCSV(x));
});
test('duplicate and blank keys are distinct conditions',()=>{
 const x=keyStats([{k:'A'},{k:' A '},{k:''}],'k');assert.equal(x.distinct,1);assert.equal(x.duplicates,1);assert.equal(x.blank,1);
});
test('repository baseline',()=>{
 const x=loadAndAudit(root);
 assert.deepEqual(x.totals,{target:3732,historical_visible:1739,historical_gap:1993,source_rows:3732,closed_tasks:0});
 assert.deepEqual(x.items.slice(0,4).map(r=>r.duplicate_match_keys),[1,1,5,4]);
 assert.deepEqual(x.shared_case_overlaps.map(r=>r.shared_case_numbers),[700,1400,700]);
 assert.equal(x.items[7].duplicate_match_keys,4);
 assert.ok(x.items[7].child_table_fields.every(r=>r.non_array_rows===200));
 assert.ok(x.items.every(r=>r.closure==='NOT_VERIFIED'));
});
test('equal count but duplicate key cannot pass',()=>{
 const t={id:'test',name:'test',key:'name',kind:'dictionary',model:'1',target:2,previous:1};
 const h={明细:[{菜单:'test',目标:2,实际:1}]},m={清单:[{菜单名:'test',条数:2}]},source='ID,name\n1,A\n2,A\n';
 const input={test:{template:{菜单名:'test',模型ID:'1',字段:[{标签:'name',字段名:'name',必填:true}]},source}};
 const x=audit([t],h,m,input,{test:source});assert.equal(x.items[0].export_reconciliation.count_gap,0);assert.equal(x.items[0].export_reconciliation.duplicate_keys,1);assert.equal(x.totals.closed_tasks,0);
 assert.ok(x.items[0].blockers.includes('EXPORT_KEY_RECONCILIATION_FAILED'));
});
test('baseline drift fails closed',()=>{
 const t={id:'test',name:'test',target:2,previous:1};assert.throws(()=>audit([t],{明细:[{菜单:'test',目标:3,实际:1}]},{清单:[{菜单名:'test',条数:2}]},{}),/baseline/);
});
