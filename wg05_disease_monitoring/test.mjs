import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DISEASES,REGIONS,buildFixture,validate,query,csv,parseCsv,dateAdd} from './core.mjs';
import {createApp,loadFixture} from './server.mjs';
const data=loadFixture();
test('file baseline and deterministic synthetic fixture',()=>{
 assert.equal(data.incidence.length,2000);assert.equal(data.prevalence.length,3000);assert.deepEqual(validate(data),[]);
 for(const k of ['incidence','prevalence'])assert.equal(csv(data[k]),csv(buildFixture()[k]));
});
for(const disease of Object.keys(DISEASES)){
 test(disease+' coverage and regional breakdown',()=>{const all=query(data,{disease});assert.equal(all.totals.incidence,400);assert.equal(all.totals.prevalence,600);
 for(const region of Object.keys(REGIONS)){const q=query(data,{disease,region});assert.equal(q.totals.incidence,40);assert.equal(q.totals.prevalence,60)}});
}
test('combined filters, counts, detail pagination',()=>{
 const q=query(data,{disease:'STROKE',region:'DEMO-REGION-01',start:'2025-01-01',end:'2025-12-31',kind:'prevalence',pageSize:100});
 const expected=data.prevalence.filter(r=>r.region_code==='DEMO-REGION-01'&&r.disease_group==='STROKE'&&r.observation_date.startsWith('2025'));
 assert.ok(expected.length);assert.equal(q.total_rows,expected.length);assert.deepEqual(new Set(q.rows.map(r=>r.id)),new Set(expected.map(r=>r.id)));
 assert.equal(query(data,{page:2}).rows.length,50);assert.equal(query(data,{page:1000}).rows.length,0);
 assert.equal(query(data,{start:'2020-01-01',end:'2020-12-31'}).totals.prevalence,0);
 assert.equal(query(data).by_disease.reduce((n,r)=>n+r.incidence,0),2000);
 assert.equal(query(data).by_region.reduce((n,r)=>n+r.prevalence,0),3000);
});
test('reject bad parameters and duplicate or non-Mock data',()=>{
 for(const f of [{start:'2025-02-30'},{start:'2025-01-01',end:'2024-01-01'},{disease:'unknown'},{region:'invalid'},{page:0},{pageSize:101},{kind:'other'}])assert.throws(()=>query(data,f),RangeError);
 assert.ok(validate({...data,incidence:[...data.incidence,data.incidence[0]]}).length);
 assert.ok(validate({...data,incidence:[{...data.incidence[0],data_class:'REAL'},...data.incidence.slice(1)]}).length);
 assert.equal(query({...data,prevalence:[...data.prevalence,{...data.prevalence[0],id:'PREV-EXTRA',observation_date:dateAdd(data.prevalence[0].observation_date,1)}]}).totals.prevalence,3000);
 assert.throws(()=>parseCsv('invalid\n'));
});
test('HTTP API and HTML route',async()=>{
 const server=createApp();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 const base='http://127.0.0.1:'+server.address().port;
 try{
 const dict=await (await fetch(base+'/api/dictionaries')).json();assert.equal(Object.keys(dict.diseases).length,5);
 const q=await (await fetch(base+'/api/monitoring?disease=DIABETES&region=DEMO-REGION-05')).json();assert.equal(q.totals.incidence,40);assert.equal(q.totals.prevalence,60);
 for(const p of ['?page=0','?disease=BAD','?page=1&page=2','?unknown=1'])assert.equal((await fetch(base+'/api/monitoring'+p)).status,400);
 assert.equal((await fetch(base+'/api/monitoring',{method:'POST'})).status,405);
 assert.equal((await fetch(base+'/missing')).status,404);
 assert.match(await (await fetch(base+'/')).text(),/慢病发病与患病监测/);
 }finally{await new Promise(resolve=>server.close(resolve))}
});
