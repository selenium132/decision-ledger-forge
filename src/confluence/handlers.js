// Import handler for Confluence decision lists. The page fetch is injected so the tests run offline.
import { extractDecisionItems, toLedgerDecisions, pageIdFrom, pageInfo, bodyToAdf } from './decisions.js';

export function makeConfluenceHandlers(store, fetchPage, clock = () => new Date().toISOString()) {
  return {
    async importPage(input) {
      const id = pageIdFrom(input);
      if (!id) return { ok: false, errors: ['give a Confluence page URL or a page id'] };
      const apiPage = await fetchPage(id);
      if (!apiPage) return { ok: false, errors: [`page ${id} not found or not visible to you`] };
      const adf = bodyToAdf(apiPage);
      const items = extractDecisionItems(adf);
      if (!items.length) return { ok: false, errors: [`page "${apiPage.title}" has no decision list`] };
      const all = await store.loadAll();
      const page = pageInfo(apiPage);
      const r = toLedgerDecisions(items, page, new Set(all.map((d) => d.id)), clock());
      if (r.decisions.length) await store.saveAll([...all, ...r.decisions]);
      return { ok: true, page: { id: page.id, title: page.title, url: page.url }, imported: r.decisions, skippedUndecided: r.skippedUndecided, skippedExisting: r.skippedExisting, refused: r.refused };
    },
  };
}

export function toImportText(res) {
  if (!res.ok) return `Could not import: ${res.errors.join('; ')}`;
  const parts = [`${res.imported.length} imported from "${res.page.title}"`];
  if (res.skippedExisting) parts.push(`${res.skippedExisting} already in the ledger`);
  if (res.skippedUndecided) parts.push(`${res.skippedUndecided} undecided item(s) left out`);
  if (res.refused.length) parts.push(`${res.refused.length} refused (${res.refused.map((x) => x.errors.join(', ')).join('; ')})`);
  return parts.join('; ');
}
