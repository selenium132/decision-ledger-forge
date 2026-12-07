// Shared handlers. Rovo actions (also exposed through rovo:mcp as tools) and the UI resolver
// both call these, so the agent, MCP clients and the issue panel see the same ledger.
import { normalizeDecision, findRelevant, search, supersede, formatForAgent, newId, STATUSES } from './core/ledger.js';
import { mutateVersioned } from './core/mutate.js';
import { safeText } from './core/safe.js';

// Where a decision came from. Confluence imports carry { kind: 'confluence', pageId }; imports saved before
// 12/7 have no `source` but keep their CF-<pageId>-<item> id.
export function sourcePageOf(d) {
  if (d?.source?.kind === 'confluence' && d.source.pageId) return String(d.source.pageId);
  const m = /^CF-(\d+)-/.exec(String(d?.id || ''));
  return m ? m[1] : null;
}

// Drop decisions whose Confluence page the caller cannot read (12/7 security review). One check per page per
// call; a failed check or a missing checker counts as "cannot read".
export async function visibleTo(decisions, canReadPage) {
  const pages = [...new Set(decisions.map(sourcePageOf).filter(Boolean))];
  if (!pages.length) return decisions;
  const ok = new Map(await Promise.all(pages.map(async (p) => {
    if (!canReadPage) return [p, false];
    try { return [p, (await canReadPage(p)) === true]; } catch { return [p, false]; }
  })));
  return decisions.filter((d) => { const p = sourcePageOf(d); return !p || ok.get(p); });
}

export function makeHandlers(store, fetchIssue, { canReadPage } = {}) {
  const loadVisible = async () => visibleTo(await store.loadAll(), canReadPage);
  return {
    async record(input) {
      return mutateVersioned(store.loadAllVersioned, store.saveAllIfUnchanged, (all) => {
        const taken = new Set(all.map((d) => d.id));
        const r = normalizeDecision(input, undefined, () => newId(taken));
        if (!r.ok) return { ok: false, errors: r.errors };
        return { ok: true, next: [...all, r.decision], decision: r.decision, warnings: r.warnings };
      }).then(({ next, ...res }) => res);
    },

    async check(issueKey) {
      const issue = await fetchIssue(issueKey);
      if (!issue) return { ok: false, errors: [`issue ${issueKey} not found or not visible to you`] };
      const all = await loadVisible();
      const hits = findRelevant(all, `${issue.summary}\n${issue.description || ''}`, issue.labels || []);
      return { ok: true, issue: { key: issueKey, summary: issue.summary }, hits };
    },

    async find(query, includeInactive = false) {
      const all = await loadVisible();
      return { ok: true, hits: search(all, query, { includeInactive }) };
    },

    // All-decisions page: optional status filter, counts for every status, newest first.
    async list(status = 'all') {
      const raw = await store.loadAll();
      const all = await visibleTo(raw, canReadPage);
      const hidden = raw.length - all.length; // decisions from Confluence pages this user cannot open
      const counts = { all: all.length };
      for (const st of STATUSES) counts[st] = all.filter((d) => d.status === st).length;
      const rows = (status === 'all' ? all : all.filter((d) => d.status === status))
        .slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return { ok: true, status, counts, decisions: rows, hidden };
    },

    async supersede(oldId, newIdArg) {
      // Both decisions must be visible to the caller; an invisible one is reported as unknown (no existence leak).
      const visible = new Set((await loadVisible()).map((d) => d.id));
      for (const id of [oldId, newIdArg]) if (!visible.has(id)) return { ok: false, errors: [`unknown decision ${id}`] };
      const r = await mutateVersioned(store.loadAllVersioned, store.saveAllIfUnchanged, (all) => {
        try { return { ok: true, next: supersede(all, oldId, newIdArg) }; } catch (e) { return { ok: false, errors: [e.message] }; }
      });
      return r.ok ? { ok: true } : r;
    },
  };
}

// Text replies for Rovo / MCP callers: short, with provenance, never invented. Stored text is quoted and cleaned.
export function toAgentText(res) {
  if (!res.ok) return `Could not complete: ${res.errors.map((e) => safeText(e, 200)).join('; ')}`;
  if (res.decision) {
    const warn = res.warnings?.length ? ` Warning: ${res.warnings.join('; ')}` : '';
    return `Recorded decision ${res.decision.id}: title="${safeText(res.decision.title, 200)}".${warn}`;
  }
  if (res.hits) {
    const head = res.issue ? `Decisions that apply to ${safeText(res.issue.key, 30)} (issue summary="${safeText(res.issue.summary, 200)}"):\n` : '';
    const body = formatForAgent(res.hits);
    // keep the untrusted-data notice on the first line
    if (!head || !res.hits.length) return head + body;
    const [note, ...rest] = body.split('\n');
    return `${note}\n${head}${rest.join('\n')}`;
  }
  return 'Done.';
}
