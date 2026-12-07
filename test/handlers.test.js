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
