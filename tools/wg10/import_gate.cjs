"use strict";
// Reference gate. No production transport, credentials or journal implementation.
// Adapter flags are contracts, not proof; real adapter must be independently verified.
async function runImport(item,adapter,journal,options={}){
  const now=options.now??Date.now();const maxAttempts=options.maxAttempts??3;
  if(!Number.isSafeInteger(maxAttempts)||maxAttempts<1||maxAttempts>10)throw Error("invalid maxAttempts");
  if(!item||!["ei_case_entry","ei_event"].includes(item.storage)||!item.key||!(/^[a-f0-9]{64}$/i.test(item.payloadHash??"")))throw Error("verified shared-table stable key and payload hash required");
  if(!adapter?.atomicUniqueKey||!adapter?.authoritativeRead||typeof adapter.read!=="function"||typeof adapter.applyAtomic!=="function"||!journal?.durableAtomicLease)throw Error("live adapter and durable atomic journal are mandatory");
  const identity=JSON.stringify([item.storage,item.key]); // Never use menu name as identity.
  const lease=await journal.claim(identity,item.payloadHash,now);
  if(!lease?.token)return {state:lease?.state??"BLOCKED_LEASE"};
  let attempts=lease.attempts??0;
  async function persist(state,extra={}){await journal.record(identity,lease.token,{state,attempts,...extra});return {state,attempts,...extra}}
  async function reconcile(){try{const r=await adapter.read(item);if(r?.state==="match"&&r.payloadHash===item.payloadHash&&r.recordId)return "match";if(r?.state==="match"||r?.state==="conflict")return "conflict";if(r?.state==="absent")return "absent";return "unknown"}catch{return "unknown"}}
  async function pending(reason){return persist("PENDING_RECONCILIATION",{reason,nextAttemptAt:now+Math.min(3600000,1000*2**Math.min(attempts,10))})}
  try{
    const existing=await reconcile();
    if(existing==="match")return await persist("VERIFIED");
    if(existing==="conflict")return await persist("BLOCKED_CONFLICT");
    if(existing==="unknown")return await pending("READ_UNCONFIRMED");
    if(attempts>=maxAttempts)return await persist("BLOCKED_RETRY_LIMIT");
    if(lease.state==="BLOCKED_CONFLICT"||lease.state==="BLOCKED_PERMANENT")return await persist(lease.state);
    if(lease.nextAttemptAt>now)return await persist("PENDING_RECONCILIATION",{reason:"BACKOFF",nextAttemptAt:lease.nextAttemptAt});
    attempts++;
    // Must be durable before any remote call. If record fails, no apply is issued.
    await journal.record(identity,lease.token,{state:"APPLYING",attempts,nextAttemptAt:null});
    let response;try{response=await adapter.applyAtomic(item,{idempotencyKey:identity,leaseToken:lease.token})}catch{response={state:"unknown"}}
    const after=await reconcile();
    if(after==="match")return await persist("VERIFIED");
    if(after==="conflict")return await persist("BLOCKED_CONFLICT");
    if(response?.state==="permanent"&&after==="absent")return await persist("BLOCKED_PERMANENT");
    return await pending("WRITE_NOT_VERIFIED");
  }finally{await journal.release(identity,lease.token)}
}

async function selfTest(){
  const assert=(v,m)=>{if(!v)throw Error(m)};
  const item={storage:"ei_case_entry",key:"SYNTHETIC-CASE-1",payloadHash:"a".repeat(64)};
  function fixture(){const entries=new Map(),locks=new Set();let server=null,writes=0,mode="normal";const journal={durableAtomicLease:true,async claim(id,h){if(locks.has(id))return{state:"BLOCKED_LEASE"};const previous=entries.get(id);if(previous&&previous.hash!==h)return{state:"BLOCKED_PAYLOAD_CHANGE"};locks.add(id);entries.set(id,{...previous,hash:h});return{...entries.get(id),token:"test-lease"}},async record(id,token,p){if(!locks.has(id)||token!=="test-lease")throw Error("lease lost");entries.set(id,{...entries.get(id),...p})},async release(id){locks.delete(id)}};const adapter={atomicUniqueKey:true,authoritativeRead:true,async read(){if(mode==="read-error")throw Error("timeout");if(mode==="conflict")return {state:"conflict"};return server?{state:"match",payloadHash:server.payloadHash,recordId:"row1"}:{state:"absent"}},async applyAtomic(it){writes++;if(mode==="not-written")throw Error("timeout");if(!server)server=it;if(mode==="lost-response")throw Error("timeout");return {state:"accepted"}}};return {journal,adapter,setMode(m){mode=m},writes:()=>writes,entries}}
  let f=fixture();let r=await runImport(item,f.adapter,f.journal,{now:100});assert(r.state==="VERIFIED"&&f.writes()===1,"first apply verified");
  r=await runImport(item,f.adapter,f.journal,{now:200});assert(r.state==="VERIFIED"&&f.writes()===1,"idempotent rerun");
  r=await runImport({...item,payloadHash:"b".repeat(64)},f.adapter,f.journal,{now:200});assert(r.state==="BLOCKED_PAYLOAD_CHANGE"&&f.writes()===1,"payload change blocked");
  f=fixture();f.setMode("lost-response");r=await runImport(item,f.adapter,f.journal,{now:100});assert(r.state==="VERIFIED"&&f.writes()===1,"lost response reconciled");
  f=fixture();f.setMode("read-error");r=await runImport(item,f.adapter,f.journal,{now:100});assert(r.state==="PENDING_RECONCILIATION"&&f.writes()===0,"read error no write");
  f=fixture();f.setMode("not-written");r=await runImport(item,f.adapter,f.journal,{now:100,maxAttempts:2});assert(r.state==="PENDING_RECONCILIATION"&&f.writes()===1,"retry journaled");
  r=await runImport(item,f.adapter,f.journal,{now:200,maxAttempts:2});assert(r.state==="PENDING_RECONCILIATION"&&f.writes()===1,"backoff");
  r=await runImport(item,f.adapter,f.journal,{now:3000,maxAttempts:2});assert(r.state==="PENDING_RECONCILIATION"&&f.writes()===2,"bounded retry");
  r=await runImport(item,f.adapter,f.journal,{now:10000,maxAttempts:2});assert(r.state==="BLOCKED_RETRY_LIMIT"&&f.writes()===2,"retry exhausted");
  f=fixture();f.setMode("conflict");r=await runImport(item,f.adapter,f.journal,{now:100});assert(r.state==="BLOCKED_CONFLICT"&&f.writes()===0,"conflict no write");
  f=fixture();f.journal.record=async()=>{throw Error("journal unavailable")};let blocked=false;try{await runImport(item,f.adapter,f.journal,{now:100})}catch{blocked=true}assert(blocked&&f.writes()===0,"persist-before-write");
  f=fixture();f.adapter.atomicUniqueKey=false;blocked=false;try{await runImport(item,f.adapter,f.journal,{now:100})}catch{blocked=true}assert(blocked&&f.writes()===0,"unsupported adapter rejected");
  return 12;
}

module.exports={runImport,selfTest};
if(require.main===module){if(!process.argv.includes('--self-test'))throw Error('reference gate is not a live importer');selfTest().then(n=>console.log('PASS '+n+' synthetic checks')).catch(e=>{console.error(e.message);process.exitCode=1;});}
