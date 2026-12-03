#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const STATES = ['draft', 'pending', 'in_progress', 'completed', 'rejected', 'withdrawn'];
const TERMINAL = new Set(['completed', 'rejected', 'withdrawn']);
const nonempty = v => v !== null && v !== undefined && v !== '' && (!Array.isArray(v) || v.length > 0);
const stringy = v => typeof v === 'string' && v.trim().length > 0;

export function audit(snapshot, attachmentsRoot = process.cwd()) {
  const failures = [];
  const advisories = [];
  const add = (code, message, ref = null) => failures.push({ code, message, ...(ref ? { ref: String(ref) } : {}) });
  const note = (code, message) => advisories.push({ code, message });
  const meta = snapshot?.meta || {};
  const collections = ['definitions', 'instances', 'tasks', 'cc'];
  for (const c of collections) if (!Array.isArray(snapshot?.[c])) add('INPUT_SCHEMA', `${c} must be an array`);
  if (failures.length) return { outcome: 'BLOCKED', failures, advisories, zero_instance_flows: [], offline_gates: {} };
  if (meta.environment !== 'demo' && meta.environment !== 'staging') add('UNSAFE_SOURCE', 'source must be demo or staging, never production');
  if (meta.complete !== true) add('INCOMPLETE_EXPORT', 'paginated exports must be independently marked complete');
  if (!stringy(meta.captured_at) || !Number.isFinite(Date.parse(meta.captured_at))) add('CAPTURE_TIME', 'missing valid capture timestamp');
  if (!stringy(meta.source)) add('SOURCE_MISSING', 'source system and version required');
  for (const c of collections) {
    const k = `${c}_total`;
    if (!Number.isSafeInteger(meta[k]) || meta[k] < 0 || meta[k] !== snapshot[c].length) {
      add('COUNT_MISMATCH', `${k} differs from received records or is absent`);
    }
  }

  function index(items, label) {
    const map = new Map();
    for (const row of items) {
      if (!row || !stringy(row.id)) { add('ID_MISSING', `${label} requires non-empty id`); continue; }
      if (map.has(row.id)) add('DUPLICATE_ID', `duplicate ${label} id`, row.id);
      else map.set(row.id, row);
    }
    return map;
  }
  const defMap = index(snapshot.definitions, 'definition');
  const instMap = index(snapshot.instances, 'instance');
  index(snapshot.tasks, 'task');
  index(snapshot.cc, 'cc');
  const active = snapshot.definitions.filter(d => d?.enabled === true && stringy(d?.id));
  const byDef = new Map(active.map(d => [d.id, []]));
  const byInstTasks = new Map();

  for (const d of snapshot.definitions) {
    if (!d) continue;
    if (typeof d.enabled !== 'boolean') add('DEFINITION_ENABLED', 'definition enabled flag must be boolean', d.id);
    if (!stringy(d.name) || !stringy(d.version)) add('DEFINITION_SCHEMA', 'definition requires name and version', d.id);
    if (!Array.isArray(d.fields) || !Array.isArray(d.nodes) || !Array.isArray(d.child_tables)) {
      add('DEFINITION_SCHEMA', 'definition fields/nodes/child_tables arrays required', d.id);
    }
    if (d.enabled && (!Array.isArray(d.nodes) || d.nodes.length === 0)) add('NODES_MISSING', 'enabled flow has no nodes', d.id);
  }
  for (const t of snapshot.tasks) {
    if (!t) continue;
    const inst = instMap.get(t.instance_id);
    if (!inst) add('ORPHAN_TASK', 'task has no matching instance', t.id);
    if (!['todo', 'done'].includes(t.state)) add('TASK_STATE', 'unknown task state', t.id);
    if (!stringy(t.node_id) || !stringy(t.assignee_id)) add('TASK_ACTOR', 'task node and assignee required', t.id);
    if (!byInstTasks.has(t.instance_id)) byInstTasks.set(t.instance_id, []);
    byInstTasks.get(t.instance_id).push(t);
  }
  const ccKeys = new Set();
  for (const c of snapshot.cc) {
    if (!c) continue;
    if (!instMap.has(c.instance_id)) add('ORPHAN_CC', 'CC has no matching instance', c.id);
    if (!stringy(c.recipient_id) || !['read', 'unread'].includes(c.state)) add('CC_SCHEMA', 'invalid CC recipient or read state', c.id);
    const key = `${c.instance_id}:${c.recipient_id}`;
    if (ccKeys.has(key)) add('DUPLICATE_CC', 'duplicate CC for instance and recipient', c.id);
    ccKeys.add(key);
    if (instMap.get(c.instance_id)?.status === 'draft') add('CC_DRAFT', 'draft must not deliver CC', c.id);
  }

  let attachments = 0, childRows = 0;
  const root = path.resolve(attachmentsRoot);
  for (const i of snapshot.instances) {
    if (!i) continue;
    const d = defMap.get(i.definition_id);
    if (!d) { add('ORPHAN_INSTANCE', 'instance has no definition', i.id); continue; }
    if (d.enabled) byDef.get(d.id)?.push(i);
    if (i.definition_version !== d.version) add('VERSION_DRIFT', 'instance definition version differs from catalog', i.id);
    if (!STATES.includes(i.status)) { add('STATE_UNKNOWN', 'unknown flow state', i.id); continue; }
    if (i.is_demo !== true) note('NOT_DEMO', `instance ${i.id} not explicitly marked as demo`);
    if (!i.form || typeof i.form !== 'object' || Array.isArray(i.form)) add('FORM_MISSING', 'instance has no form object', i.id);
    if (!Array.isArray(i.history) || !Array.isArray(i.attachments)) add('INSTANCE_SCHEMA', 'history/attachments arrays required', i.id);
    const form = i.form && typeof i.form === 'object' ? i.form : {};
    if (i.status !== 'draft') {
      for (const f of d.fields || []) if (f?.required && !nonempty(form[f.key])) add('REQUIRED_FIELD', `missing required field: ${f.key}`, i.id);
    }
    if (i.status === 'draft' && i.editable !== true) add('DRAFT_EDIT', 'draft must be editable in its originating account', i.id);
    const tasks = byInstTasks.get(i.id) || [];
    const open = tasks.filter(t => t.state === 'todo');
    const closed = tasks.filter(t => t.state === 'done');
    const history = Array.isArray(i.history) ? i.history : [];
    const events = action => history.filter(h => h.action === action && stringy(h.actor_id) && stringy(h.at));
    const validNode = node => (d.nodes || []).some(n => n.id === node);
    if (TERMINAL.has(i.status) && open.length) add('TERMINAL_TODO', 'terminal instance retains todo task', i.id);
    if (i.status === 'draft' && tasks.length) add('DRAFT_TASK', 'draft cannot create approval tasks', i.id);
    if (['pending', 'in_progress'].includes(i.status)) {
      if (!stringy(i.current_node_id) || !validNode(i.current_node_id)) add('INVALID_CURRENT_NODE', 'current node missing from published workflow', i.id);
      if (!open.some(t => t.node_id === i.current_node_id && Array.isArray(t.actions) && t.actions.includes('approve'))) {
        add('NOT_APPROVABLE', 'no active approval task at current node with approval permission', i.id);
      }
    }
    if (i.status === 'in_progress' && events('approve').length === 0) add('NO_PROGRESS', 'in-progress instance has no earlier approval evidence', i.id);
    if (i.status === 'completed' && (events('approve').length === 0 || events('complete').length === 0)) add('INCOMPLETE_HISTORY', 'completed instance lacks approval and completion events', i.id);
    if (i.status === 'rejected' && !events('reject').some(h => stringy(h.reason))) add('REJECT_REASON', 'rejected instance lacks signed rejection reason', i.id);
    if (i.status === 'withdrawn' && events('withdraw').length === 0) add('WITHDRAW_HISTORY', 'withdrawn instance lacks withdrawal event', i.id);
    for (const t of closed) if (!history.some(h => h.task_id === t.id && stringy(h.actor_id) && stringy(h.at))) {
      add('DONE_HISTORY', 'done task lacks matching signed history', t.id);
    }
    for (const t of open) if (i.status === 'draft' || TERMINAL.has(i.status)) add('TASK_INCONSISTENT', 'todo task inconsistent with flow state', t.id);

    const children = i.children && typeof i.children === 'object' ? i.children : {};
    for (const table of d.child_tables || []) {
      const rows = children[table.name];
      if (table.required && (!Array.isArray(rows) || rows.length === 0) && i.status !== 'draft') add('CHILD_MISSING', `missing mandatory child table ${table.name}`, i.id);
      for (const row of Array.isArray(rows) ? rows : []) {
        childRows++;
        if (row.parent_instance_id !== i.id) add('CHILD_PARENT', 'child-parent reference mismatch', i.id);
        for (const f of table.fields || []) if (f.required && !nonempty(row[f.key])) add('CHILD_FIELD', `child missing ${f.key}`, i.id);
      }
    }
    if (d.attachments_required && i.status !== 'draft' && (!Array.isArray(i.attachments) || i.attachments.length === 0)) add('ATTACHMENT_MISSING', 'mandatory flow attachment missing', i.id);
    for (const a of Array.isArray(i.attachments) ? i.attachments : []) {
      attachments++;
      if (!stringy(a.relative_path) || !/^[a-f0-9]{64}$/i.test(a.sha256 || '')) { add('ATTACHMENT_SCHEMA', 'attachment needs relative_path and SHA256', i.id); continue; }
      try {
        const p = path.resolve(root, a.relative_path);
        if (!p.startsWith(root + path.sep) || !fs.existsSync(p)) throw Error('not a local child of attachments root');
        const real = fs.realpathSync(p);
        if (!real.startsWith(fs.realpathSync(root) + path.sep)) throw Error('symlink escapes attachments root');
        const data = fs.readFileSync(real);
        if (!data.length || crypto.createHash('sha256').update(data).digest('hex') !== a.sha256.toLowerCase()) throw Error('unreadable, empty or SHA mismatch');
      } catch (e) { add('ATTACHMENT_UNREADABLE', `attachment verification failed: ${e.message}`, i.id); }
    }
  }

  const zero = active.filter(d => (byDef.get(d.id) || []).length === 0).map(d => ({ id: d.id, name: d.name, version: d.version }));
  for (const f of zero) add('ZERO_INSTANCE', `enabled flow has zero instances: ${f.name}`, f.id);
  for (const d of active) if (!(byDef.get(d.id) || []).some(i => i.is_demo === true)) add('NO_DEMO_INSTANCE', `enabled flow has no flagged demo instance: ${d.name}`, d.id);
  const covered = Object.fromEntries(STATES.map(s => [s, snapshot.instances.filter(i => i?.is_demo === true && i.status === s).length]));
  for (const [s, n] of Object.entries(covered)) if (n === 0) add('STATE_SAMPLE_MISSING', `no demonstrable ${s} example`, s);
  if (attachments === 0) add('NO_ATTACHMENTS', 'no referenced attachments to validate');
  if (active.some(d => (d.child_tables || []).length > 0) && childRows === 0) add('NO_CHILD_ROWS', 'child tables configured but no detail records');
  const complete = meta.complete === true && collections.every(c => meta[`${c}_total`] === snapshot[c].length);
  return {
    outcome: failures.length ? 'BLOCKED' : 'OFFLINE_READY',
    source: { environment: meta.environment, captured_at: meta.captured_at, complete },
    counts: { definitions: snapshot.definitions.length, enabled: active.length, instances: snapshot.instances.length, tasks: snapshot.tasks.length, cc: snapshot.cc.length, attachments, child_rows: childRows, demo_statuses: covered },
    zero_instance_flows: complete ? zero : [],
    offline_gates: {
      '08-01': complete && active.length > 0 && !failures.some(f => ['INPUT_SCHEMA','COUNT_MISMATCH','INCOMPLETE_EXPORT','SOURCE_MISSING','UNSAFE_SOURCE'].includes(f.code)) ? 'READY_FOR_INDEPENDENT_CATALOG_CHECK' : 'BLOCKED',
      '08-02': complete ? (zero.length ? 'ZERO_INSTANCES_FOUND' : 'NONE_IN_EXPORT') : 'UNKNOWN',
      '08-03--08-12': failures.length ? 'FAILED_OR_INCOMPLETE' : 'OFFLINE_CHECKS_PASS',
      '08-13': 'REQUIRES_LIVE_END_TO_END_PROOF'
    },
    failures, advisories,
    production_acceptance: 'NOT_VERIFIED',
    message: 'OFFLINE_READY never means the live workflow, authorization, CC delivery, or attachment URL works. Verify on isolated demo server with readback and signed receipts.'
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const file = process.argv[2];
  if (!file) { console.error('Usage: node scripts/wg08_audit.mjs <workflow-export.json> [attachment-dir]'); process.exit(2); }
  try {
    const report = audit(JSON.parse(fs.readFileSync(file, 'utf8')), process.argv[3] || path.dirname(path.resolve(file)));
    console.log(JSON.stringify(report, null, 2));
    if (report.outcome !== 'OFFLINE_READY') process.exitCode = 1;
  } catch (e) { console.error(`Input error: ${e.message}`); process.exitCode = 2; }
}
