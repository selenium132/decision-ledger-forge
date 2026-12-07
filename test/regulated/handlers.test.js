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
  assert.match(imp, /In force:\n- id=CC-001/);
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

const oldDecision = { id: 'D-keep30', title: 'Keep the sterilization cycle at 30 minutes', rationale: 'seal retest pending', scope: ['sterilization'], status: 'active', decidedAt: '2026-12-01', createdAt: '2026-12-01' };
const mkFull = (extra = {}) => {
  const st = memStore({ ledger: [oldDecision, { ...oldDecision, id: 'CF-77-x', title: 'Confluence decision', source: { kind: 'confluence', pageId: '77' } }] });
  const names = async (ids) => new Map(ids.map((i) => [i, `Name of ${i}`]));
  return { st, h: makeRegulatedHandlers(st, async () => issue, clock, { names, canReadPage: async () => false, ...extra }) };
};

test('replace: the named decision is marked replaced only when the change comes into force', async () => {
  const { h, st } = mkFull();
  assert.ok((await h.propose({ ...input, replaces: 'D-keep30' }, 'ana')).ok);
  await h.approve('CC-001', 'raj');
  assert.equal(st.raw().find((d) => d.id === 'D-keep30').status, 'active');
  const r = await h.approve('CC-001', 'mei');
  assert.equal(r.replaced, 'D-keep30');
  const old = st.raw().find((d) => d.id === 'D-keep30');
  assert.deepEqual([old.status, old.supersededBy], ['superseded', 'CC-001']);
  assert.ok(st.rawState().trail[0].detail.replaces === 'D-keep30'); // recorded in the hash-chained trail
});

test('replace: unknown, invisible or inactive decisions are refused at proposal', async () => {
  const { h } = mkFull();
  assert.match((await h.propose({ ...input, replaces: 'D-nope' }, 'ana')).errors[0], /unknown decision/);
  assert.match((await h.propose({ ...input, replaces: 'CF-77-x' }, 'ana')).errors[0], /unknown decision/); // page not readable
});

test('names and labels: page rows carry display names, not account ids; panel says in force', async () => {
  const { h } = mkFull();
  await h.propose({ ...input, replaces: 'D-keep30' }, 'ana'); await h.approve('CC-001', 'raj'); await h.approve('CC-001', 'mei');
  const row = (await h.changes('zoe')).changes[0];
  assert.deepEqual([row.statusLabel, row.proposedBy, row.approvedBy.join('|'), row.replacesTitle], ['in force', 'Name of ana', 'Name of raj|Name of mei', oldDecision.title]);
  assert.equal(JSON.stringify(row).includes('"raj"'), false);
  const rep = toRegulatedText(await h.report('CC-001'));
  assert.match(rep, /Approved by: name="Name of raj", name="Name of mei"/);
  assert.match(rep, /status=in force/);
});

test('verify: the page check passes, then names the edited entry', async () => {
  const { h, st } = mkFull();
  await h.propose(input, 'ana'); await h.approve('CC-001', 'raj');
  assert.deepEqual((await h.verify()).trail, { ok: true, entries: 2 });
  st.tamper((s) => { s.trail[1].detail.comment = 'edited'; return s; });
  assert.deepEqual((await h.verify()).trail, { ok: false, brokenAt: 2, entry: { action: 'approve', decisionId: 'CC-001' } });
});

test('a change row does not reveal the id or title of a replaced decision the viewer cannot see', async () => {
  let readable = true;
  const st = memStore({ ledger: [{ ...oldDecision, id: 'CF-77-x', title: 'Restricted decision', source: { kind: 'confluence', pageId: '77' } }] });
  const h = makeRegulatedHandlers(st, async () => issue, clock, { names: async () => new Map(), canReadPage: async () => readable });
  assert.ok((await h.propose({ ...input, replaces: 'CF-77-x' }, 'ana')).ok);
  assert.equal((await h.changes('ana')).changes[0].replaces, 'CF-77-x');
  readable = false;
  const row = (await h.changes('zoe')).changes[0];
  assert.deepEqual([row.replaces, row.replacesTitle], [null, null]);
  assert.equal(JSON.stringify(row).includes('CF-77'), false);
});
