// Shared handlers. Rovo actions (also exposed through rovo:mcp as tools) and the UI resolver
// both call these, so the agent, MCP clients and the issue panel see the same ledger.
import { normalizeDecision, findRelevant, search, supersede, formatForAgent, STATUSES } from './core/ledger.js';

export function makeHandlers(store, fetchIssue) {
  return {
    async record(input) {
      const r = normalizeDecision(input);
      if (!r.ok) return { ok: false, errors: r.errors };
      const all = await store.loadAll();
      all.push(r.decision);
      await store.saveAll(all);
      return { ok: true, decision: r.decision };
    },

    async check(issueKey) {
      const issue = await fetchIssue(issueKey);
      if (!issue) return { ok: false, errors: [`issue ${issueKey} not found or not visible to you`] };
      const all = await store.loadAll();
      const hits = findRelevant(all, `${issue.summary}\n${issue.description || ''}`, issue.labels || []);
      return { ok: true, issue: { key: issueKey, summary: issue.summary }, hits };
    },

    async find(query, includeInactive = false) {
      const all = await store.loadAll();
      return { ok: true, hits: search(all, query, { includeInactive }) };
    },

    // All-decisions page: optional status filter, counts for every status, newest first.
    async list(status = 'all') {
      const all = await store.loadAll();
      const counts = { all: all.length };
      for (const st of STATUSES) counts[st] = all.filter((d) => d.status === st).length;
      const rows = (status === 'all' ? all : all.filter((d) => d.status === status))
        .slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return { ok: true, status, counts, decisions: rows };
    },

    async supersede(oldId, newId) {
      const all = await store.loadAll();
      try {
        const next = supersede(all, oldId, newId);
        await store.saveAll(next);
        return { ok: true };
      } catch (e) {
        return { ok: false, errors: [e.message] };
      }
    },
  };
}

// Text replies for Rovo / MCP callers: short, with provenance, never invented.
export function toAgentText(res) {
  if (!res.ok) return `Could not complete: ${res.errors.join('; ')}`;
  if (res.decision) return `Recorded decision ${res.decision.id}: ${res.decision.title}`;
  if (res.hits) {
    const head = res.issue ? `Decisions that apply to ${res.issue.key} (${res.issue.summary}):\n` : '';
    return head + formatForAgent(res.hits);
  }
  return 'Done.';
}
