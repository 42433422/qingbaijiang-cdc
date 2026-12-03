import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {specs,generate,verify,csv,parseCsv,negativeControls} from './wg05_core.mjs';
const root=dirname(fileURLToPath(import.meta.url));
const folder=join(root,'CSV');
const expected=generate(specs);
if(process.argv.length>2 && !(process.argv.length===3&&process.argv[2]==='--generate'))throw new Error('only optional --generate supported');
if(process.argv[2]==='--generate'){mkdirSync(folder,{recursive:true});for(const [g,n,c,f] of specs)writeFileSync(join(folder,g+'_'+n+'.csv'),csv(expected[g],f),'utf8');}
const actual={};let deterministic=true;
for(const [g,n,c,f] of specs){const text=readFileSync(join(folder,g+'_'+n+'.csv'),'utf8');actual[g]=parseCsv(text,f);if(text!==csv(expected[g],f))deterministic=false;}
const errors=verify(actual,specs),controls=negativeControls(actual,specs);const receipt={counts:specs.map(([g,n,c])=>({id:g,name:n,target:c,actual:actual[g].length})),total:Object.values(actual).reduce((n,r)=>n+r.length,0),errors,deterministic,negative_controls:controls,scope:'OFFLINE_SYNTHETIC_ONLY',production_status:'NOT_VERIFIED'};console.log(JSON.stringify(receipt,null,2));if(errors.length||!deterministic||controls.some(x=>!x.rejected))process.exitCode=1;
