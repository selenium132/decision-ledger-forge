import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { makeRegulatedHandlers, toRegulatedText } from '../../src/regulated/handlers.js';
import { memStore } from '../helpers/memstore.js';

const issue = { summary: 'Shorten sterilization cycle for housing', description: '', labels: [] };
const input = { title: 'Sterilization cycle fixed at 134C for 18 min', rationale: 'Validation run VR-22', riskClass: 'high', regulationRef: 'ISO 13485 7.5.2', scope: 'sterilization, cycle' };
let n = 0;
const clock = () => `2026-12-04T00:00:${String(n++).padStart(2, '0')}Z`;
const mk = () => { const st = memStore(); return { st, h: makeRegulatedHandlers(st, async () => issue, clock) }; };

test('scenario 1 approve: high risk becomes effective only after two other people approve', async () => {
  const { h } = mk();
  assert.ok((await h.propose(input, 'ana')).ok);
  assert.equal((await h.approve('CC-001', 'raj')).decision.status, 'proposed');
  assert.equal((await h.approve('CC-001', 'mei')).decision.status, 'active');
  const imp = toRegulatedText(await h.impact('QA-1'));
  assert.match(imp, /Effective:\n- id=CC-001/);
});

test('scenario 2 refuse: self-approval, duplicate approval, missing identity, missing reference', async () => {
  const { h, st } = mk();
  await h.propose(input, 'ana');
  assert.match(toRegulatedText(await h.approve('CC-001', 'ana')), /^Refused: .*proposer cannot approve/);
  await h.approve('CC-001', 'raj');
  assert.match(toRegulatedText(await h.approve('CC-001', 'raj')), /already approved/);
  assert.equal((await h.approve('CC-001', null)).ok, false);
  assert.equal((await h.propose({ ...input, regulationRef: '' }, 'ana')).ok, false);
  assert.equal(st.rawState().decisions.length, 1);
  assert.equal(st.rawState().decisions[0].approvals.length, 1); // refusals changed nothing
});

test('scenario 3 tamper: report passes, then names the first edited entry', async () => {
  const { h, st } = mk();
  await h.propose(input, 'ana'); await h.approve('CC-001', 'raj'); await h.approve('CC-001', 'mei');
  assert.match(toRegulatedText(await h.report('CC-001')), /trail verified \(4 entries\)/);
  st.tamper((s) => { s.trail[1].actor = 'someone.else'; return s; });
  assert.match(toRegulatedText(await h.report('CC-001')), /TRAIL BROKEN at entry 2/);
});

test('manifest: agent actions and MCP tools are defined actions that point at exported handlers', async () => {
  const m = parse(readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8')).modules;
  const keys = new Set(m.action.map((a) => a.key));
  const fn = Object.fromEntries(m.function.map((f) => [f.key, f.handler.replace('index.', '')]));
  const src = readFileSync(new URL('../../src/index.js', import.meta.url), 'utf8');
  for (const list of [m['rovo:agent'][0].actions, m['rovo:mcp'][0].tools]) {
    for (const k of ['propose-change', 'impact-check', 'audit-report']) assert.ok(list.includes(k), k);
    assert.ok(!list.includes('approve-change')); // 12/7: approval is a person on the Jira page, not a tool
    for (const k of list) assert.ok(keys.has(k), `action ${k} missing`);
  }
  for (const a of m.action) assert.match(src, new RegExp(`export const ${fn[a.function]} `), a.key);
  for (const a of m.action) for (const [k, v] of Object.entries(a.inputs)) assert.ok(v.title && v.type && v.description, `${a.key}.${k}`);
});

// 12/7: on the demo site the first real report said "TRAIL BROKEN at entry 1" for an untouched trail.
// The store does not keep object key order, and the hash used to depend on it. This store returns keys sorted.
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
function sortedStore() {
  let s = { decisions: [], trail: [] };
  let rev = 0;
  const load = async () => sortKeys(JSON.parse(JSON.stringify(s)));
  return {
    loadState: load,
    loadStateVersioned: async () => ({ rev, data: await load() }),
    saveStateIfUnchanged: async (r, x) => { if (r !== rev) return false; s = sortKeys(JSON.parse(JSON.stringify(x))); rev += 1; return true; },
    tamper: (f) => { s = f(structuredClone(s)); },
  };
}

test('trail still verifies when the store returns object keys in a different order', async () => {
  const st = sortedStore();
  const h = makeRegulatedHandlers(st, async () => issue, clock);
  await h.propose(input, 'ana'); await h.approve('CC-001', 'raj', 'reviewed'); await h.approve('CC-001', 'mei');
  assert.match(toRegulatedText(await h.report('CC-001')), /trail verified \(4 entries\)/);
  st.tamper((s) => { s.trail[0].detail.riskClass = 'low'; return s; });
  assert.match(toRegulatedText(await h.report('CC-001')), /TRAIL BROKEN at entry 1/);
});

test('issue panel: a change is pending until the second approval, then in force', async () => {
  const { h } = mk();
  await h.propose(input, 'ana');
  let r = await h.issueChanges('QA-1');
  assert.deepEqual([r.effective.length, r.pending.length, r.pending[0].have, r.pending[0].need], [0, 1, 0, 2]);
  await h.approve('CC-001', 'raj');
  r = await h.issueChanges('QA-1');
  assert.deepEqual([r.effective.length, r.pending[0].have], [0, 1]);
  await h.approve('CC-001', 'mei');
  r = await h.issueChanges('QA-1');
  assert.deepEqual([r.effective.length, r.pending.length, r.effective[0].have], [1, 0, 2]);
  assert.equal('proposer' in r.effective[0], false); // no account ids sent to the panel
});
