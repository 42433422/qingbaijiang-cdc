"use strict";
// WG10-12: read-only rollback planning. Never deletes, mutates, or opens a live database.
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const sha=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const nonempty=x=>typeof x==='string'&&x.trim().length>0;
function planRollback(receipt){
  const fail=reason=>({status:'BLOCKED',reason,executionAllowed:false});
  if(!receipt||receipt.environment!=='isolated-demo'||receipt.complete!==true||!nonempty(receipt.batch)||!nonempty(receipt.snapshotId))return fail('isolated complete batch snapshot required');
  const b=receipt.backup;
  if(!b||!sha(b.sha256)||!sha(b.restoredSha256)||b.sha256!==b.restoredSha256||b.restoreVerified!==true||b.snapshotId!==receipt.snapshotId)return fail('verified same-snapshot backup and restore required');
  if(!Array.isArray(receipt.rows)||!receipt.rows.length||receipt.rows.length!==receipt.expectedCount)return fail('complete candidate enumeration required');
  const seen=new Set();
  for(const r of receipt.rows){
    if(!r||r.batch!==receipt.batch||r.dataClass!=='SYNTHETIC_DEMO_ONLY'||r.createdByBatch!==true||r.externalReferences!==0||r.changedSinceSnapshot!==false||!nonempty(r.storage)||!nonempty(r.id)||!sha(r.payloadHash))return fail('candidate provenance, external references or current hash not safe');
    const k=JSON.stringify([r.storage,r.id]);if(seen.has(k))return fail('duplicate physical candidate');seen.add(k);
  }
  const digest=crypto.createHash('sha256').update(JSON.stringify(receipt.rows.map(r=>[r.storage,r.id,r.payloadHash]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))).digest('hex');
  return {status:'PLAN_ONLY',candidateCount:seen.size,planDigest:digest,executionAllowed:false,requires:['independent live snapshot and restore evidence','approved reverse dependency order','transactional compare-and-swap and post-rollback reconciliation']};
}
function selfTest(){
  const hash='a'.repeat(64), fixture=()=>({environment:'isolated-demo',complete:true,batch:'TEST',snapshotId:'S1',backup:{sha256:hash,restoredSha256:hash,restoreVerified:true,snapshotId:'S1'},expectedCount:1,rows:[{storage:'test',id:'row-1',batch:'TEST',dataClass:'SYNTHETIC_DEMO_ONLY',createdByBatch:true,externalReferences:0,changedSinceSnapshot:false,payloadHash:hash}]});
  const good=planRollback(fixture());assert.equal(good.status,'PLAN_ONLY');assert.equal(good.executionAllowed,false);assert.equal(good.candidateCount,1);
  for(const mutate of [r=>r.environment='production',r=>r.backup.restoreVerified=false,r=>r.backup.snapshotId='S2',r=>r.rows[0].batch='OTHER',r=>r.rows[0].createdByBatch=false,r=>r.rows[0].externalReferences=1,r=>r.rows[0].changedSinceSnapshot=true,r=>r.rows[0].dataClass='REAL',r=>r.expectedCount=2,r=>{r.rows.push({...r.rows[0]});r.expectedCount=2}]){
    const r=fixture();mutate(r);assert.equal(planRollback(r).status,'BLOCKED');
  }
  return 11;
}
module.exports={planRollback,selfTest};
if(require.main===module){if(process.argv.length!==3||process.argv[2]!=='--self-test')throw Error('offline rollback planning library; no execution interface');console.log('PASS '+selfTest()+' rollback planning cases');}
