import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDecision, findRelevant, supersede, current, search, formatForAgent } from '../src/core/ledger.js';

let n = 0;
const mk = (o, date = '2026-11-01') => {
  const r = normalizeDecision({ decidedAt: date, ...o }, '2026-12-01T00:00:00Z', () => 'D' + ++n);
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.decision;
};

test('rejects a decision without rationale', () => {
  const r = normalizeDecision({ title: 'Use Postgres for billing' });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /rationale/);
});

test('finds the decision a new issue would contradict, ignores unrelated ones', () => {
  const ds = [
    mk({ title: 'Refunds over 500 USD need finance approval', rationale: 'Audit finding Q3', scope: 'refund, finance' }),
    mk({ title: 'Mobile app drops Android 9 support', rationale: 'Under 1% of sessions', scope: 'android, mobile' }),
  ];
  const hits = findRelevant(ds, 'Support agents should issue refunds up to 800 USD without waiting', ['support']);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].decision.title, 'Refunds over 500 USD need finance approval');
  assert.ok(hits[0].matched.includes('refund') || hits[0].matched.includes('refunds'));
});

test('different issues surface different decisions', () => {
  const ds = [
    mk({ title: 'Refunds over 500 USD need finance approval', rationale: 'Audit', scope: 'refund' }),
    mk({ title: 'Mobile app drops Android 9 support', rationale: 'Usage', scope: 'android' }),
  ];
  assert.equal(findRelevant(ds, 'Crash on Android 9 login screen')[0].decision.scope.includes('android'), true);
  assert.equal(findRelevant(ds, 'Customer asks for refund of order')[0].decision.scope.includes('refund'), true);
});

test('superseded decisions stop applying and current() follows the chain', () => {
  let ds = [
    mk({ title: 'Release train every two weeks', rationale: 'Team size', scope: 'release' }),
    mk({ title: 'Release train every week', rationale: 'Faster feedback', scope: 'release' }, '2026-11-20'),
  ];
  ds = supersede(ds, ds[0].id, ds[1].id);
  const hits = findRelevant(ds, 'Plan the next release');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].decision.title, 'Release train every week');
  assert.equal(current(ds, ds[0].id).id, ds[1].id);
  assert.throws(() => supersede(ds, ds[1].id, ds[0].id), /cycle/);
});

test('search can include history and formats provenance for the agent', () => {
  let ds = [
    mk({ title: 'Store logs for 30 days', rationale: 'Cost', scope: 'logs, retention', sourceUrl: 'https://example.atlassian.net/wiki/x', owner: 'Ops' }),
    mk({ title: 'Store logs for 90 days', rationale: 'Compliance', scope: 'logs, retention' }),
  ];
  ds = supersede(ds, ds[0].id, ds[1].id);
  assert.equal(search(ds, 'log retention').length, 1);
  const all = search(ds, 'log retention', { includeInactive: true });
  assert.equal(all.length, 2);
  assert.ok(all.some((r) => r.decision.status === 'superseded'));
  const text = formatForAgent(all);
  assert.match(text, /source="https:\/\/example/);
  assert.match(text, /status=superseded/);
});

test('matched words are shown in the issue\'s own spelling, not as stems', async () => {
  const { relatedness } = await import('../src/core/ledger.js');
  const r = relatedness({ scope: ['hous'], title: 'Housing rule', rationale: 'x' }, 'Shorten the cycle for housing');
  assert.deepEqual(r.matched, ['housing']);
});

test('noise without a scope hit is dropped when another decision matches much more closely', () => {
  const mk = (id, title, scope) => ({ id, title, rationale: 'r', scope, status: 'active', decidedAt: '2026-12-01' });
  const ds = [mk('A', 'Keep the housing sterilization cycle at 30 minutes', ['hous', 'steriliz', 'cycle', 'minute']),
    mk('B', 'Clear labels before each housing cycle', ['clear', 'label'])];
  const hits = findRelevant(ds, 'Shorten the housing sterilization cycle from 30 to 22 minutes');
  assert.deepEqual(hits.map((h) => h.decision.id), ['A']);
});

test('a planted high-scoring decision cannot hide a decision with a scope hit', () => {
  const mk = (id, title, scope) => ({ id, title, rationale: 'r', scope, status: 'active', decidedAt: '2026-12-01' });
  const planted = mk('P', 'housing sterilization cycle minutes shorten housing sterilization cycle', ['hous', 'steriliz', 'cycle', 'minute', 'shorten']);
  const real = mk('R', 'Seal retest after a cycle change', ['cycle']);
  const ids = findRelevant([planted, real], 'Shorten the housing sterilization cycle from 30 to 22 minutes').map((h) => h.decision.id);
  assert.ok(ids.includes('R'));
});

test('relative cut can raise the bar by at most RELATIVE_CAP points', async () => {
  const { RELATIVE_CAP } = await import('../src/core/ledger.js');
  const mk = (id, title, scope) => ({ id, title, rationale: 'r', scope, status: 'active', decidedAt: '2026-12-01' });
  const huge = mk('H', 'alpha beta gamma delta epsilon zeta', ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']);
  const weak = mk('W', 'theta iota kappa', []); // title-only hits: 3 terms x 2 = 6 = threshold 3 + cap 3
  const ids = findRelevant([huge, weak], 'alpha beta gamma delta epsilon zeta theta iota kappa', [], { limit: 10 }).map((h) => h.decision.id);
  assert.equal(RELATIVE_CAP, 3);
  assert.ok(ids.includes('W'));
});
