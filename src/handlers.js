// Shared handlers. Rovo actions (also exposed through rovo:mcp as tools) and the UI resolver
// both call these, so the agent, MCP clients and the issue panel see the same ledger.
import { normalizeDecision, findRelevant, relatedness, search, supersede, formatForAgent, newId, STATUSES } from './core/ledger.js';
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

  // Hits and drift for one issue against the decisions the caller can see.
  async function analyse(all, issue) {
    const text = `${issue.summary}\n${issue.description || ''}`;
    const hits = findRelevant(all, text, issue.labels || []);
    // Drift (12/7): the issue still matches a decision that has been replaced. Reported with what replaced it,
    // so work planned against the old rule is caught. Only decisions the caller can see are considered.
    const replaced = all.filter((d) => d.status === 'superseded').map((d) => ({ ...d, status: 'active' }));
    const state = store.loadState ? await store.loadState().catch(() => null) : null;
    const byId = new Map([...all, ...((state && state.decisions) || [])].map((d) => [d.id, d]));
    const drift = findRelevant(replaced, text, issue.labels || [], { relative: 0 }).filter((hit) => {
      // The issue of the change that did the replacing (e.g. QAX-1) describes the old and the new rule alike.
      // If it relates to the replacing decision at least as closely as to the old one, it is not drift.
      const by = byId.get(hit.decision.supersededBy);
      return !(by && relatedness(by, text, issue.labels || []).score >= hit.score);
    }).map((hit) => {
      const by = byId.get(hit.decision.supersededBy);
      return { decision: { ...hit.decision, status: 'superseded' }, matched: hit.matched,
        replacedBy: by ? { id: by.id, title: by.title, status: by.status } : null };
    });
    return { hits, drift };
  }
  return {
    async record(input) {
      return mutateVersioned(store.loadAllVersioned, store.saveAllIfUnchanged, (all) => {
        const taken = new Set(all.map((d) => d.id));
        const r = normalizeDecision(input, undefined, () => newId(taken));
        if (!r.ok) return { ok: false, errors: r.errors };
        return { ok: true, next: [...all, r.decision], decision: r.decision, warnings: r.warnings };
      }).then(({ next, ...res }) => res);
    },

    // Sample data for a site with no Rovo (12/9): one replaced and one active decision, so the panel, drift and the
    // list page can be tried right away. Safe to press twice: it adds nothing if the sample title is already there.
    async seedSample() {
      const OLD = 'Sample: sterilization cycle keeps the standard hold';
      const NEW = 'Sample: sterilization cycle may use the short hold';
      const all = await store.loadAll();
      if (all.some((d) => d.title === OLD || d.title === NEW)) return { ok: true, added: 0 };
      const o = await this.record({ title: OLD, rationale: 'Sample decision. Original validation run.', scope: 'sterilization, cycle, standard, hold', owner: 'Sample owner' });
      if (!o.ok) return o;
      const n = await this.record({ title: NEW, rationale: 'Sample decision. A later validation run allowed a shorter cycle.', scope: 'sterilization, cycle, short, hold', owner: 'Sample owner' });
      if (!n.ok) return n;
      const r = await this.supersede(o.decision.id, n.decision.id);
      return r.ok ? { ok: true, added: 2 } : r;
    },

    async check(issueKey) {
      const issue = await fetchIssue(issueKey);
      if (!issue) return { ok: false, errors: [`issue ${issueKey} not found or not visible to you`] };
      const all = await loadVisible();
      return { ok: true, issue: { key: issueKey, summary: issue.summary }, ...(await analyse(all, issue)) };
    },

    // Project-wide drift scan (12/11): every open issue the caller can read, checked the same way the panel checks
    // one issue. Lists the issues that still follow a replaced decision, so stale work is found without opening
    // each issue. `searchIssues` returns up to `limit` open issues as { key, summary, description, labels }.
    async scanDrift(searchIssues, limit = 50) {
      const issues = (await searchIssues(limit)) || [];
      const all = await loadVisible();
      if (!all.some((d) => d.status === 'superseded')) return { ok: true, scanned: issues.length, flagged: [], noReplaced: true };
      const flagged = [];
      for (const issue of issues) {
        const { drift } = await analyse(all, issue);
        if (drift.length) flagged.push({ key: issue.key, summary: issue.summary, drift: drift.map((x) => ({ id: x.decision.id, title: x.decision.title, replacedBy: x.replacedBy })) });
      }
      return { ok: true, scanned: issues.length, flagged, noReplaced: false };
    },

    async find(query, includeInactive = false) {
      const all = await loadVisible();
      return { ok: true, hits: search(all, query, { includeInactive }) };
    },

    // All-decisions page: optional status filter, counts for every status, newest first.
    async list(status = 'all') {
      // No count of hidden decisions: a count would tell people without page access that restricted records exist.
      const all = await loadVisible();
      const counts = { all: all.length };
      for (const st of STATUSES) counts[st] = all.filter((d) => d.status === st).length;
      const rows = (status === 'all' ? all : all.filter((d) => d.status === status))
        .slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return { ok: true, status, counts, decisions: rows };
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
    const drift = (res.drift || []).map((x) => `- replaced decision id=${safeText(x.decision.id, 60)} title="${safeText(x.decision.title, 200)}" replaced by ${x.replacedBy ? `id=${safeText(x.replacedBy.id, 60)} title="${safeText(x.replacedBy.title, 200)}"` : 'a newer decision'}`);
    const driftText = drift.length ? `\nDrift: this issue still matches decisions that were replaced. Check it against what replaced them:\n${drift.join('\n')}` : '';
    if (!head || !res.hits.length) return head + body + driftText;
    const [note, ...rest] = body.split('\n');
    return `${note}\n${head}${rest.join('\n')}${driftText}`;
  }
  return 'Done.';
}
