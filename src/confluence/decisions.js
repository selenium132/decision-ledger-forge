// Confluence decision lists -> ledger decisions. Pure functions: no Forge imports, so they are tested offline.
// A Confluence page body in Atlassian Document Format (ADF) holds decision lists as
// { type: 'decisionList', content: [{ type: 'decisionItem', attrs: { localId, state: 'DECIDED' | 'UNDECIDED' }, content: [...] }] }.
import { normalizeDecision } from '../core/ledger.js';

const textOf = (n) => (!n ? '' : typeof n === 'string' ? n : n.type === 'text' ? n.text || '' : (n.content || []).map(textOf).join(' ')).replace(/\s+/g, ' ').trim();

// Walk the page in reading order. Keep the last heading and the last paragraph seen before each list:
// they are the only context the page gives a decision, and become the "why" of the imported record.
export function extractDecisionItems(adf) {
  const items = [];
  let heading = '';
  let lead = '';
  // Paragraphs inside lists and tables are items, not the sentence that introduces a decision list.
  const QUIET = new Set(['bulletList', 'orderedList', 'taskList', 'table']);
  const walk = (node, quiet = false) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'heading') { heading = textOf(node); lead = ''; return; }
    if (node.type === 'paragraph') { const t = textOf(node); if (t && !quiet) lead = t; return; }
    if (node.type === 'decisionList') {
      for (const it of node.content || []) {
        if (it.type !== 'decisionItem') continue;
        items.push({ localId: it.attrs?.localId || null, state: String(it.attrs?.state || '').toUpperCase(), text: textOf(it), heading, lead });
      }
      return;
    }
    (node.content || []).forEach((c) => walk(c, quiet || QUIET.has(node.type)));
  };
  walk(adf);
  return items;
}

export function pageIdFrom(input) {
  const s = String(input || '').trim();
  const m = s.match(/\/pages\/(\d+)/) || s.match(/[?&]pageId=(\d+)/) || s.match(/^(\d{3,})$/);
  return m ? m[1] : null;
}

// Only DECIDED items become decisions. UNDECIDED ones are open questions, so they are counted and left out.
// The id is stable (page + item), which makes a second import of the same page a no-op.
export function toLedgerDecisions(items, page, existingIds = new Set(), now = new Date().toISOString()) {
  const out = { decisions: [], skippedUndecided: 0, skippedExisting: 0, refused: [] };
  items.forEach((it, i) => {
    if (it.state !== 'DECIDED') { out.skippedUndecided += 1; return; }
    const id = `CF-${page.id}-${it.localId || i + 1}`;
    if (existingIds.has(id)) { out.skippedExisting += 1; return; }
    const why = it.lead ? it.lead : `Recorded in a decision list of the Confluence page "${page.title}"${it.heading ? `, section "${it.heading}"` : ''}.`;
    // The id and the source are set by the server (fixedId / source), never read from user input.
    // The page link goes through the same https + Atlassian host check as a typed link.
    const r = normalizeDecision({ title: it.text, rationale: why, scope: undefined, owner: page.owner || '', sourceUrl: page.url, decidedAt: page.decidedAt }, now, undefined, { fixedId: id, source: { kind: 'confluence', pageId: String(page.id) } });
    if (r.ok) out.decisions.push(r.decision); else out.refused.push({ id, errors: r.errors });
  });
  return out;
}

// Confluence REST v2 returns the link parts separately: base ("https://<site>/wiki") + webui ("/spaces/KEY/pages/ID/Title").
export function pageInfo(apiPage) {
  const links = apiPage._links || {};
  return {
    id: String(apiPage.id),
    title: apiPage.title || `page ${apiPage.id}`,
    url: links.base && links.webui ? `${links.base}${links.webui}` : null,
    decidedAt: (apiPage.version?.createdAt || '').slice(0, 10) || undefined,
    // Who decided: the Confluence space the notes live in (a team), not the person who typed the page.
    owner: apiPage.spaceName ? `${String(apiPage.spaceName).slice(0, 80)} (Confluence)` : '',
  };
}

export function bodyToAdf(apiPage) {
  const raw = apiPage.body?.atlas_doc_format?.value;
  if (!raw) return null;
  return typeof raw === 'string' ? JSON.parse(raw) : raw;
}
