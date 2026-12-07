import test from 'node:test';
import { memStore } from '../helpers/memstore.js';
import assert from 'node:assert/strict';
import { extractDecisionItems, toLedgerDecisions, pageIdFrom, pageInfo, bodyToAdf } from '../../src/confluence/decisions.js';
import { makeConfluenceHandlers, toImportText } from '../../src/confluence/handlers.js';
import { makeHandlers } from '../../src/handlers.js';

const t = (text) => ({ type: 'text', text });
const adf = {
  type: 'doc', version: 1,
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [t('Sterilization')] },
    { type: 'paragraph', content: [t('Validation run VR-22 finished on Monday.')] },
    { type: 'decisionList', attrs: { localId: 'dl1' }, content: [
      { type: 'decisionItem', attrs: { localId: 'a1', state: 'DECIDED' }, content: [t('Keep the sterilization cycle at 30 minutes or longer')] },
      { type: 'decisionItem', attrs: { localId: 'a2', state: 'DECIDED' }, content: [t('Retest the housing seal after every cycle change')] },
      { type: 'decisionItem', attrs: { localId: 'a3', state: 'UNDECIDED' }, content: [t('Who owns the validation report?')] },
    ] },
    { type: 'heading', attrs: { level: 2 }, content: [t('Alarms')] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [t('not a decision')] }] }] },
    { type: 'panel', content: [{ type: 'decisionList', content: [{ type: 'decisionItem', attrs: { localId: 'b1', state: 'DECIDED' }, content: [t('Alarm threshold stays at 85 dB')] }] }] },
  ],
};
const apiPage = {
  id: '12345', title: 'QA weekly notes',
  version: { createdAt: '2026-12-02T09:30:00.000Z' },
  body: { atlas_doc_format: { value: JSON.stringify(adf) } },
  _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/QA/pages/12345/QA+weekly+notes' },
};

test('extracts decision items in reading order with the section and the paragraph before them', () => {
  const items = extractDecisionItems(adf);
  assert.deepEqual(items.map((i) => i.localId), ['a1', 'a2', 'a3', 'b1']);
  assert.equal(items[0].heading, 'Sterilization');
  assert.equal(items[0].lead, 'Validation run VR-22 finished on Monday.');
  assert.equal(items[3].heading, 'Alarms');   // nested in a panel
  assert.equal(items[3].lead, '');            // a heading resets the paragraph before it
});

test('only DECIDED items become decisions; undecided ones are counted and left out', () => {
  const r = toLedgerDecisions(extractDecisionItems(adf), pageInfo(apiPage));
  assert.equal(r.decisions.length, 3);
  assert.equal(r.skippedUndecided, 1);
  assert.ok(r.decisions.every((d) => d.status === 'active'));
});

test('source link points at the page and ids are stable per page and item', () => {
  const r = toLedgerDecisions(extractDecisionItems(adf), pageInfo(apiPage));
  assert.ok(r.decisions.every((d) => d.sourceUrl === 'https://example.atlassian.net/wiki/spaces/QA/pages/12345/QA+weekly+notes'));
  assert.deepEqual(r.decisions.map((d) => d.id), ['CF-12345-a1', 'CF-12345-a2', 'CF-12345-b1']);
  assert.equal(r.decisions[0].decidedAt, '2026-12-02');
});

test('every imported decision has a reason: the paragraph before the list, or the page and section', () => {
  const r = toLedgerDecisions(extractDecisionItems(adf), pageInfo(apiPage));
  assert.match(r.decisions[0].rationale, /Validation run VR-22/);
  assert.match(r.decisions[2].rationale, /QA weekly notes.*Alarms/);
});

test('a second import of the same page adds nothing', () => {
  const first = toLedgerDecisions(extractDecisionItems(adf), pageInfo(apiPage));
  const again = toLedgerDecisions(extractDecisionItems(adf), pageInfo(apiPage), new Set(first.decisions.map((d) => d.id)));
  assert.equal(again.decisions.length, 0);
  assert.equal(again.skippedExisting, 3);
});

test('page id is read from a URL, a pageId query or a bare number', () => {
  assert.equal(pageIdFrom('https://x.atlassian.net/wiki/spaces/QA/pages/12345/QA+weekly+notes'), '12345');
  assert.equal(pageIdFrom('https://x.atlassian.net/wiki/pages/viewpage.action?pageId=777'), '777');
  assert.equal(pageIdFrom(' 4321 '), '4321');
  assert.equal(pageIdFrom('hello'), null);
});


test('import handler writes to the same ledger the panel, the agent and the list page read', async () => {
  const st = memStore();
  const c = makeConfluenceHandlers(st, async (id) => (id === '12345' ? apiPage : null), () => '2026-12-07T00:00:00Z');
  const res = await c.importPage('https://example.atlassian.net/wiki/spaces/QA/pages/12345/QA+weekly+notes');
  assert.equal(res.ok, true);
  assert.equal(res.imported.length, 3);
  assert.match(toImportText(res), /3 imported from "QA weekly notes"; 1 undecided item\(s\) left out/);
  const h = makeHandlers(st, async () => ({ summary: 'Shorten sterilization cycle for housing', description: '', labels: [] }), { canReadPage: async (id) => id === '12345' });
  const hits = (await h.check('QA-1')).hits;
  assert.equal(hits[0].decision.id, 'CF-12345-a1');
  assert.match(hits[0].decision.sourceUrl, /\/pages\/12345\//);
  assert.match(toImportText(await c.importPage('12345')), /0 imported.*3 already in the ledger/);
});

test('import handler refuses clearly: no id, unknown page, page without a decision list', async () => {
  const c = makeConfluenceHandlers(memStore(), async (id) => (id === '900' ? { id: '900', title: 'Empty', body: { atlas_doc_format: { value: '{"type":"doc","content":[]}' } }, _links: {} } : null));
  assert.match(toImportText(await c.importPage('nope')), /URL or a page id/);
  assert.match(toImportText(await c.importPage('999')), /not found or not visible/);
  assert.match(toImportText(await c.importPage('900')), /no decision list/);
});

test('list page: status filter, counts for every status, newest first', async () => {
  const st = memStore();
  const h = makeHandlers(st, async () => null);
  const a = await h.record({ title: 'Refunds over 500 USD need finance approval', rationale: 'Audit finding' });
  const b = await h.record({ title: 'Refunds over 1000 USD need finance approval', rationale: 'Policy review' });
  await h.supersede(a.decision.id, b.decision.id);
  const all = await h.list();
  assert.deepEqual(all.counts, { all: 2, active: 1, superseded: 1, revoked: 0 });
  const active = await h.list('active');
  assert.deepEqual(active.decisions.map((d) => d.id), [b.decision.id]);
  assert.equal((await h.list('superseded')).decisions[0].supersededBy, b.decision.id);
  assert.equal((await h.list('revoked')).decisions.length, 0);
});

test('body without ADF is handled', () => {
  assert.equal(bodyToAdf({ id: '1' }), null);
  assert.deepEqual(extractDecisionItems(null), []);
});

test('imported reason is the paragraph text itself, and the owner is the Confluence space', () => {
  const page = pageInfo({ id: '9', title: 'Notes', spaceName: 'Device Quality', _links: { base: 'https://x.atlassian.net/wiki', webui: '/spaces/DQ/pages/9' } });
  assert.equal(page.owner, 'Device Quality (Confluence)');
  const r = toLedgerDecisions([{ state: 'DECIDED', localId: 'a', text: 'Keep the cycle at 30 minutes', lead: 'Two seal samples leaked.' }], page);
  assert.equal(r.decisions[0].rationale, 'Two seal samples leaked.');
  assert.equal(r.decisions[0].owner, 'Device Quality (Confluence)');
});
