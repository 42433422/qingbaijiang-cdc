import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { audit } from './wg08_audit.mjs';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'wg08-test-'));
fs.writeFileSync(path.join(folder, 'attachment.txt'), 'WG08 synthetic evidence\n', 'utf8');
const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, 'attachment.txt'))).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const att = () => [{ relative_path: 'attachment.txt', sha256: hash }];
function example() {
  const status = ['draft','pending','in_progress','completed','rejected','withdrawn'];
  const instances = status.map((s, n) => ({
    id: `synthetic-${n}`, definition_id: 'flow-demo', definition_version: 'v1',
    is_demo: true, status: s, editable: s === 'draft',
    form: s === 'draft' ? {} : { reason: 'test only' },
    current_node_id: ['pending','in_progress'].includes(s) ? 'approval' : null,
    history: [],
    attachments: s === 'draft' ? [] : att(),
    children: { items: s === 'draft' ? [] : [{ parent_instance_id: `synthetic-${n}`, content: 'demo' }] }
  }));
  instances[2].history = [{action:'approve', task_id:'t-old', actor_id:'tester-2',at:'2026-12-03T00:00:00Z'}];
  instances[3].history = [{action:'approve',task_id:'t-done',actor_id:'tester-2',at:'2026-12-03T00:00:00Z'}, {action:'complete',actor_id:'engine-demo',at:'2026-12-03T00:00:01Z'}];
  instances[4].history = [{action:'reject',reason:'sample rejection',actor_id:'tester-2',at:'2026-12-03T00:00:00Z'}];
  instances[5].history = [{action:'withdraw',actor_id:'tester-1',at:'2026-12-03T00:00:00Z'}];
  return {
    meta:{ environment:'demo',source:'synthetic fixture / offline test',captured_at:'2026-12-03T00:00:00Z',complete:true, definitions_total:1,instances_total:6,tasks_total:3,cc_total:1 },
    definitions:[{ id:'flow-demo', name:'synthetic approval', version:'v1',enabled:true,fields:[{key:'reason',required:true}],nodes:[{id:'start'},{id:'approval'},{id:'end'}],child_tables:[{name:'items',required:true,fields:[{key:'content',required:true}]}],attachments_required:true }],
    instances,
    tasks:[
      {id:'t-pend',instance_id:'synthetic-1',state:'todo',node_id:'approval',assignee_id:'tester-2',actions:['approve','reject']},
      {id:'t-old',instance_id:'synthetic-2',state:'done',node_id:'start',assignee_id:'tester-1',actions:['approve']},
      {id:'t-done',instance_id:'synthetic-3',state:'done',node_id:'approval',assignee_id:'tester-2',actions:['approve']},
      {id:'t-progress',instance_id:'synthetic-2',state:'todo',node_id:'approval',assignee_id:'tester-2',actions:['approve']}
    ],
    cc:[{id:'cc-one',instance_id:'synthetic-3',recipient_id:'observer-1',state:'unread'}]
  };
}
function fixture() { const x=example();x.meta.tasks_total=x.tasks.length;return x; }
function codes(r) { return new Set(r.failures.map(x => x.code)); }
test('full synthetic status matrix passes OFFLINE only', () => {
  const r = audit(fixture(),folder); assert.equal(r.outcome,'OFFLINE_READY'); assert.deepEqual(r.zero_instance_flows,[]);
  assert.equal(r.production_acceptance,'NOT_VERIFIED'); assert.equal(r.offline_gates['08-13'],'REQUIRES_LIVE_END_TO_END_PROOF');
});
test('missing or partial source is not a zero-instance proof', () => {
  const x=fixture();x.meta.complete=false;const r=audit(x,folder);
  assert.equal(r.offline_gates['08-02'],'UNKNOWN'); assert.ok(codes(r).has('INCOMPLETE_EXPORT'));
});
test('enabled but no instance is accurately flagged', () => {
  const x=fixture();x.definitions.push({...x.definitions[0],id:'empty-flow',name:'empty template'});x.meta.definitions_total++;
  const r=audit(x,folder); assert.ok(r.zero_instance_flows.some(x=>x.id==='empty-flow'));assert.ok(codes(r).has('ZERO_INSTANCE'));
});
test('production input fails closed', () => {
  const x=fixture();x.meta.environment='production';assert.ok(codes(audit(x,folder)).has('UNSAFE_SOURCE'));
});
test('required field and child-parent integrity are checked', () => {
  const x=fixture();delete x.instances[3].form.reason;x.instances[3].children.items[0].parent_instance_id='wrong';
  const r=audit(x,folder);assert.ok(codes(r).has('REQUIRED_FIELD'));assert.ok(codes(r).has('CHILD_PARENT'));
});
test('tampered attachment is rejected', () => {
  const x=fixture();x.instances[1].attachments[0].sha256='0'.repeat(64);
  assert.ok(codes(audit(x,folder)).has('ATTACHMENT_UNREADABLE'));
});
test('path traversal is rejected', () => {
  const x=fixture();x.instances[1].attachments[0].relative_path='../bad.txt';
  assert.ok(codes(audit(x,folder)).has('ATTACHMENT_UNREADABLE'));
});
test('pending approval requires assigned actionable task', () => {
  const x=fixture();x.tasks=x.tasks.filter(t=>t.id!=='t-pend');x.meta.tasks_total--;
  assert.ok(codes(audit(x,folder)).has('NOT_APPROVABLE'));
});
test('rejection must have actual reason', () => {
  const x=fixture();delete x.instances[4].history[0].reason;
  assert.ok(codes(audit(x,folder)).has('REJECT_REASON'));
});
test('terminal state cannot keep pending tasks', () => {
  const x=fixture();x.tasks.push({id:'t-err',instance_id:'synthetic-3',state:'todo',node_id:'approval',assignee_id:'tester-2',actions:['approve']});x.meta.tasks_total++;
  assert.ok(codes(audit(x,folder)).has('TERMINAL_TODO'));
});
test('duplicate task IDs are never accepted', () => {
  const x=fixture();x.tasks.push({...x.tasks[0]});x.meta.tasks_total++;
  assert.ok(codes(audit(x,folder)).has('DUPLICATE_ID'));
});
test('CC target must exist and may not be draft', () => {
  const x=fixture();x.cc[0].instance_id='synthetic-0';
  assert.ok(codes(audit(x,folder)).has('CC_DRAFT'));
});
