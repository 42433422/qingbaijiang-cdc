import {parseCsv,inspectSource,verifyEvidence} from './group02_audit.mjs';

function runTests(){
  const assert=(ok,msg)=>{if(!ok)throw Error("test failed: "+msg);};
  const m={id:"02-X",name:"test",target:2,model:"1",table:"t"};
  const template={菜单名:"test",模型ID:"1",字段:[{标签:"类型",字段名:"type_id",组件类型:"relationForm",表名:"t",必填:true},{标签:"类型",字段名:"type_name",组件类型:"input",表名:"t"}]};
  const csv='ID,类型,类型_2\r\nx,abc,"a,b"\r\ny,def,"a\nb"\r\n';
  const s=inspectSource(m,csv,template,{条数:2},{实际:0},{成功:2});
  assert(s.public.sourceErrors.length===0,"valid source");
  assert(s.public.fieldMapping[1].field==="type_name"&&s.public.fieldMapping[1].column==="类型_2","duplicate label maps by order");
  assert(parseCsv(csv).rows[1].类型_2==="a\nb","multiline CSV");
  let rejected=false;try{parseCsv('ID,a\nx,"unclosed');}catch{rejected=true;}assert(rejected,"malformed CSV");
  assert(inspectSource(m,"ID,类型,类型_2\nx,a,b\nx,c,d",template,{条数:2},{实际:0},{成功:2}).public.sourceErrors.length>0,"duplicate source id");
  assert(!verifyEvidence([m],[s],null).eligibleForClose,"no live evidence");
  const e={version:1,environment:"demo",complete:true,batch:"test",sourceRevision:"a".repeat(40),observedAt:"2026-01-01T00:00:00Z",modules:[{id:m.id,modelId:m.model,complete:true,storageRef:"s",listRef:"l",statsRef:"t",identityRef:"i",mappingRef:"m",filterRef:"f",listCount:2,statsCount:2,records:[{sourceId:"x",persisted:true,visible:true,recordRef:"r1"},{sourceId:"y",persisted:true,visible:true,recordRef:"r2"}]}]};
  const copy=()=>JSON.parse(JSON.stringify(e));
  assert(verifyEvidence([m],[s],e).eligibleForClose,"complete positive evidence");
  let q=copy();q.modules[0].records[1].visible=false;q.modules[0].listCount=1;q.modules[0].statsCount=1;assert(!verifyEvidence([m],[s],q).eligibleForClose&&verifyEvidence([m],[s],q).modules[0].persistedHidden===1,"persisted hidden");
  q=copy();q.modules[0].records[1].recordRef="r1";assert(!verifyEvidence([m],[s],q).eligibleForClose,"duplicate physical row");
  q=copy();q.modules[0].records.pop();assert(!verifyEvidence([m],[s],q).eligibleForClose,"missing evidence");
  q=copy();q.modules[0].statsCount=3;assert(!verifyEvidence([m],[s],q).eligibleForClose,"stats mismatch");
  q=copy();q.environment="production";assert(!verifyEvidence([m],[s],q).eligibleForClose,"production rejected");
  q=copy();q.modules[0].records[1]={sourceId:"y",persisted:false,visible:false};q.modules[0].listCount=1;q.modules[0].statsCount=1;assert(verifyEvidence([m],[s],q).modules[0].confirmedMissing===1&&!verifyEvidence([m],[s],q).eligibleForClose,"confirmed missing is not closure");
  return 12;
}
console.log('Passed '+runTests()+' group02 offline checks');
