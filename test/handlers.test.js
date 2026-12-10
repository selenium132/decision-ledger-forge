import test from 'node:test';
import { memStore } from './helpers/memstore.js';
import assert from 'node:assert/strict';
import { makeHandlers, toAgentText } from '../src/handlers.js';

const issues = {
  'SUP-1': { summary: 'Let support issue refunds up to 800 USD', description: 'Customers wait too long', labels: [] },
  'MOB-2': { summary: 'Crash on Android 9 login', description: '', labels: ['mobile'] },
};

test('record -> check -> supersede round trip through the same handlers the agent and MCP use', async () => {
  const h = makeHandlers(memStore(), async (k) => issues[k] || null);
  const a = await h.record({ title: 'Refunds over 500 USD need finance approval', rationale: 'Audit finding', scope: 'refund' });
  assert.ok(a.ok);
  assert.match(toAgentText(a), /Recorded decision/);

  const c1 = await h.check('SUP-1');
  assert.equal(c1.hits.length, 1);
  assert.match(toAgentText(c1), /Decisions that apply to SUP-1/);
  assert.equal((await h.check('MOB-2')).hits.length, 0);
  assert.match(toAgentText(await h.check('NOPE-9')), /not found/);

  const b = await h.record({ title: 'Refunds over 1000 USD need finance approval', rationale: 'Policy review', scope: 'refund' });
  assert.ok((await h.supersede(a.decision.id, b.decision.id)).ok);
  const c2 = await h.check('SUP-1');
  assert.deepEqual(c2.hits.map((x) => x.decision.id), [b.decision.id]);
  assert.equal((await h.find('refund', true)).hits.length, 2);
});

test('missing rationale is refused with a readable message', async () => {
  const h = makeHandlers(memStore(), async () => null);
  assert.match(toAgentText(await h.record({ title: 'Ship on Fridays' })), /rationale is required/);
});

test('list does not reveal how many decisions are hidden by Confluence page permissions', async () => {
  const st = memStore({ ledger: [
    { id: 'D-1', title: 'Open decision', rationale: 'r', scope: [], status: 'active', decidedAt: '2026-12-01', createdAt: '1' },
    { id: 'CF-77-a', title: 'From a page', rationale: 'r', scope: [], status: 'active', decidedAt: '2026-12-01', createdAt: '2', source: { kind: 'confluence', pageId: '77' } },
  ] });
  const h = makeHandlers(st, async () => null, { canReadPage: async () => false });
  const r = await h.list('all');
  assert.equal(r.counts.all, 1);
  assert.equal('hidden' in r, false);
  assert.equal(JSON.stringify(r).includes('CF-77'), false);
});

test('drift: an issue that still matches a replaced decision is flagged with what replaced it', async () => {
  const keep = { id: 'CF-1-a', title: 'Keep the housing sterilization cycle at 30 minutes', rationale: 'seal leaked', scope: ['hous', 'steriliz', 'cycle', 'minute'], status: 'superseded', supersededBy: 'CC-001', decidedAt: '2026-12-01', createdAt: '1' };
  const st = memStore({ ledger: [keep], state: { decisions: [{ id: 'CC-001', title: 'Allow a 22 minute cycle once the seal retest passes', status: 'active' }], trail: [] } });
  const h = makeHandlers(st, async () => ({ summary: 'Print the housing sterilization run sheet with the 30 minute cycle', description: '', labels: [] }), { canReadPage: async () => true });
  const r = await h.check('QAX-4');
  assert.equal(r.hits.length, 0);
  assert.equal(r.drift.length, 1);
  assert.deepEqual([r.drift[0].decision.id, r.drift[0].replacedBy.id], ['CF-1-a', 'CC-001']);
  assert.match(toAgentText(r), /Drift: .*\n- replaced decision id=CF-1-a .* replaced by id=CC-001/);
});

test('drift: replaced decisions from pages the caller cannot read are not reported', async () => {
  const keep = { id: 'CF-1-a', title: 'Keep the housing sterilization cycle at 30 minutes', rationale: 'r', scope: ['hous', 'steriliz', 'cycle'], status: 'superseded', supersededBy: 'CC-001', decidedAt: '2026-12-01', createdAt: '1', source: { kind: 'confluence', pageId: '1' } };
  const st = memStore({ ledger: [keep] });
  const h = makeHandlers(st, async () => ({ summary: 'housing sterilization cycle run sheet', description: '', labels: [] }), { canReadPage: async () => false });
  assert.equal((await h.check('QAX-4')).drift.length, 0);
});

test('drift: the issue of the change that replaced the decision is not flagged against the decision it replaced', async () => {
  const keep = { id: 'CF-1-a', title: 'Keep the housing sterilization cycle at 30 minutes', rationale: 'seal leaked', scope: ['hous', 'steriliz', 'cycle', 'minute'], status: 'superseded', supersededBy: 'CC-001', decidedAt: '2026-12-01', createdAt: '1' };
  const st = memStore({ ledger: [keep], state: { decisions: [{ id: 'CC-001', title: 'Allow a 22 minute housing sterilization cycle once the seal retest passes', rationale: 'seal retest', scope: ['hous', 'steriliz', 'cycle', 'minute'], status: 'active' }], trail: [] } });
  const h = makeHandlers(st, async () => ({ summary: 'Change housing sterilization cycle from 30 to 22 minutes', description: 'Seal retest passed', labels: [] }), { canReadPage: async () => true });
  assert.equal((await h.check('QAX-1')).drift.length, 0);
});

test('seedSample adds one replaced and one active decision, and only once', async () => {
  const h = makeHandlers(memStore(), async (k) => ({ summary: 'Plan the standard hold for the sterilization cycle', description: '', labels: [] }));
  assert.equal((await h.seedSample()).added, 2);
  assert.equal((await h.seedSample()).added, 0);
  const l = await h.list('all');
  assert.equal(l.decisions.length, 2);
  assert.equal(l.decisions.filter((d) => d.status === 'superseded').length, 1);
  const c = await h.check('X-1');
  assert.equal(c.drift.length, 1);
});

test('scanDrift lists only open issues that follow a replaced decision, with what replaced it', async () => {
  const h = makeHandlers(memStore(), async () => null);
  const open = [
    { key: 'OPS-1', summary: 'Plan the standard hold for the sterilization cycle', description: '', labels: [] },
    { key: 'OPS-2', summary: 'Update the onboarding checklist wording', description: '', labels: [] },
    { key: 'OPS-3', summary: 'Short hold sterilization cycle trial', description: '', labels: [] },
  ];
  const search = async () => open;
  // nothing replaced yet: nothing to find, and it says so
  const none = await h.scanDrift(search);
  assert.deepEqual([none.scanned, none.flagged.length, none.noReplaced], [3, 0, true]);
  await h.seedSample();
  const r = await h.scanDrift(search);
  assert.equal(r.scanned, 3);
  assert.deepEqual(r.flagged.map((f) => f.key), ['OPS-1']);
  assert.match(r.flagged[0].drift[0].replacedBy.title, /short hold/);
  // the same issues a user cannot read are never passed in; an empty search is a clean scan
  assert.equal((await h.scanDrift(async () => [])).flagged.length, 0);
});
