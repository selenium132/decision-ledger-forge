import test from 'node:test';
import assert from 'node:assert/strict';
import { propose, approve, supersedeApproved, impactCheck, auditReport, verifyTrail } from '../../src/regulated/audit.js';
import { buildSample } from '../../sample/regulated_sample.js';

const T = '2026-12-01T00:00:00Z';

test('proposal needs a risk class and a regulation reference', () => {
  const r = propose({ decisions: [], trail: [] }, { title: 'Change the torque spec', rationale: 'x', proposer: 'a' }, T);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /riskClass/);
  assert.match(r.errors.join(), /regulationRef/);
});

test('proposer cannot approve own change; duplicate approver refused', () => {
  const s = buildSample();
  assert.equal(approve(s, 'CC-003', 'tom.software', T).ok, false);
  assert.equal(approve(s, 'CC-003', 'mei.engineering', T).ok, false); // CC-003 is still proposed with mei already approved
});

test('high risk needs two approvals, medium one', () => {
  const s = buildSample();
  const byId = Object.fromEntries(s.decisions.map((d) => [d.id, d]));
  assert.equal(byId['CC-001'].status, 'active');
  assert.equal(byId['CC-002'].status, 'active');
  assert.equal(byId['CC-003'].status, 'proposed'); // only 1 of 2
  const r = approve(s, 'CC-003', 'raj.regulatory', T);
  assert.equal(r.state.decisions.find((d) => d.id === 'CC-003').status, 'active');
});

test('audit trail verifies and detects tampering', () => {
  const s = buildSample();
  assert.deepEqual(verifyTrail(s.trail), { ok: true, entries: s.trail.length });
  const bad = s.trail.map((e) => ({ ...e }));
  bad[2] = { ...bad[2], actor: 'someone.else' };
  assert.equal(verifyTrail(bad).ok, false);
  assert.equal(verifyTrail(bad).brokenAt, 3);
  assert.equal(verifyTrail(s.trail.slice(1)).ok, false); // deleting the first entry
});

test('impact check separates effective from pending decisions', () => {
  const s = buildSample();
  const a = impactCheck(s, 'Shorten sterilization cycle for the housing to raise throughput');
  assert.equal(a.effective[0].decision.id, 'CC-001');
  const b = impactCheck(s, 'Edit alarm threshold in firmware release 4.2');
  assert.equal(b.effective.length, 0);
  assert.equal(b.pending[0].decision.id, 'CC-003');
});

test('supersede requires an effective replacement and is logged', () => {
  let s = buildSample();
  assert.equal(supersedeApproved(s, 'CC-002', 'CC-003', 'ana.quality', T).ok, false); // CC-003 not effective yet
  s = approve(s, 'CC-003', 'raj.regulatory', T).state;
  const r = supersedeApproved(s, 'CC-002', 'CC-003', 'ana.quality', T);
  assert.ok(r.ok);
  assert.equal(r.state.decisions.find((d) => d.id === 'CC-002').status, 'superseded');
  assert.equal(verifyTrail(r.state.trail).ok, true);
});

test('audit report lists approvals and events for one decision', () => {
  const rep = auditReport(buildSample(), 'CC-001');
  assert.equal(rep.approvals.length, 2);
  assert.deepEqual(rep.events.map((e) => e.action), ['propose', 'approve', 'approve', 'effective']);
  assert.equal(rep.trail.ok, true);
});

test('impact check reports every scope-matching change even next to a planted high-scoring one', async () => {
  const { impactCheck } = await import('../../src/regulated/audit.js');
  const d = (id, title, scope, status = 'active') => ({ id, title, rationale: 'r', scope, status, decidedAt: '2026-12-01', regulationRef: 'SOP-1' });
  const state = { decisions: [d('CC-001', 'housing sterilization cycle minutes housing sterilization cycle', ['hous', 'steriliz', 'cycle', 'minute', 'shorten']),
    d('CC-002', 'Labels before a housing run', ['hous'])], trail: [] };
  const r = impactCheck(state, 'Shorten the housing sterilization cycle from 30 to 22 minutes');
  assert.deepEqual(r.effective.map((h) => h.decision.id).sort(), ['CC-001', 'CC-002']);
});

test('impact check has no count limit: many weaker matches cannot push a relevant change out', async () => {
  const { impactCheck } = await import('../../src/regulated/audit.js');
  const d = (id, title, scope) => ({ id, title, rationale: 'r', scope, status: 'active', decidedAt: '2026-12-01', regulationRef: 'SOP-1' });
  const filler = Array.from({ length: 12 }, (_, i) => d(`CC-${String(i + 10).padStart(3, '0')}`, `housing sterilization cycle minutes note ${i}`, ['hous', 'steriliz', 'cycle', 'minute']));
  const state = { decisions: [...filler, d('CC-001', 'Seal retest after a cycle change', ['cycle'])], trail: [] };
  const ids = impactCheck(state, 'Shorten the housing sterilization cycle from 30 to 22 minutes').effective.map((h) => h.decision.id);
  assert.equal(ids.length, 13);
  assert.ok(ids.includes('CC-001'));
});
