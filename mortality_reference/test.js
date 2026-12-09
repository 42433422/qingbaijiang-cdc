"use strict";
function selfCheck(core){
  let passed=0;
  function check(x,label){if(!x)throw new Error("FAIL: "+label);passed++;}
  function rejects(fn,label){let rejected=false;try{fn();}catch(e){rejected=true;}check(rejected,label);}
  const initial=core.demo(), q={from:2024,to:2025,region:"ALL"},s=core.stats(initial,q);
  check(s.count===24,"unique deaths");
  check(s.denominator.population===60000&&s.denominator.complete,"annual person-years");
  check(s.rate===40,"mortality per 100k");
  check(s.groups.reduce((a,b)=>a+b.count,0)===s.count,"group reconciliation");
  check(Math.abs(s.groups.reduce((a,b)=>a+b.percentage,0)-100)<1e-9,"composition");
  check(s.groups[0].rank===1&&s.groups[0].count===8,"cause ranking");
  check(s.groups[1].rank===2&&s.groups[2].rank===2,"ties");
  check(s.trend[0].count===10&&s.trend[1].count===14,"trend");
  check(core.details(initial,{...q,group:s.groups[0].group}).total===8,"group drilldown");
  check(core.details(initial,{...q,year:2024}).total===10,"year drilldown");
  check(core.details(initial,{...q,limit:2,offset:2}).rows.length===2,"paging");
  check(core.stats(initial,{...q,region:"DEMO-A"}).count===12,"region filter");
  const missing={...initial,population:initial.population.slice(1)};
  check(core.stats(missing,q).rate===null,"missing denominator");
  const incomplete=core.setPopulation(initial,{year:2024,region:"DEMO-A",population:10000,complete:false});
  check(core.stats(incomplete,q).rate===null,"incomplete reporting");
  check(core.stats(initial,{from:2024,to:2024,region:"DEMO-B"}).rate===25,"region-year rate");
  rejects(()=>core.collect(initial,[initial.deaths[0]]),"duplicate");
  rejects(()=>core.collect(initial,[{id:"DEMO-NEW",date:"2025-02-30",region:"DEMO-A",code:"I21.9"}]),"invalid date");
  rejects(()=>core.collect(initial,[{id:"DEMO-NEW",date:"2025-02-28",region:"DEMO-A",code:"X99.999"}]),"unknown code");
  rejects(()=>core.collect(initial,[{id:"REAL-NEW",date:"2025-02-28",region:"DEMO-A",code:"I21.9"}]),"non-demo identifier");
  rejects(()=>core.collect(initial,[{id:"DEMO-NEW",date:"2025-02-28",region:"DEMO-A",code:"I21.9"},initial.deaths[0]]),"atomic invalid batch");
  check(initial.deaths.length===24,"batch rejection no mutation");
  const added=core.collect(initial,[{id:"DEMO-NEW",date:"2025-02-28",region:"DEMO-A",code:"I21.9"}]);
  check(core.stats(added,q).count===25&&initial.deaths.length===24,"new record statistics");
  check(core.stats({...initial,deaths:[]},q).rate===0,"zero confirmed deaths");
  check(core.stats(initial,{from:2026,to:2026,region:"ALL"}).rate===null,"empty missing reporting not zero rate");
  rejects(()=>core.stats(initial,{from:2025,to:2024,region:"ALL"}),"invalid year range");
  return passed;
}
console.log("PASS "+selfCheck(require("./core"))+" assertions");
