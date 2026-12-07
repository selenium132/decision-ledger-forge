// Handlers for regulated change control. Same functions serve the Rovo agent, rovo:mcp tools and the UI.
// The actor always comes from the platform identity, never from caller input, so "approve as someone else" is not possible.
import { propose, approve, impactCheck, auditReport } from './audit.js';

export function makeRegulatedHandlers(store, fetchIssue, clock = () => new Date().toISOString()) {
  const mutate = async (fn) => {
    const state = await store.loadState();
    const r = fn(state);
    if (!r.ok) return r;
    await store.saveState(r.state);
    return { ok: true, state: r.state };
  };
  const need = (actor) => (actor ? null : { ok: false, errors: ['caller identity is missing; nothing was changed'] });
  return {
    async propose(input, actor) {
      const e = need(actor); if (e) return e;
      const r = await mutate((s) => propose(s, { ...input, scope: toList(input.scope), proposer: actor }, clock()));
      return r.ok ? { ok: true, decision: r.state.decisions.at(-1) } : r;
    },
    async approve(id, actor, comment) {
      const e = need(actor); if (e) return e;
      const r = await mutate((s) => approve(s, id, actor, clock(), comment || ''));
      return r.ok ? { ok: true, decision: r.state.decisions.find((d) => d.id === id) } : r;
    },
    async impact(issueKey) {
      const issue = await fetchIssue(issueKey);
      if (!issue) return { ok: false, errors: [`issue ${issueKey} not found or not visible to you`] };
      const state = await store.loadState();
      return { ok: true, issue: { key: issueKey, summary: issue.summary }, impact: impactCheck(state, `${issue.summary}\n${issue.description || ''}`, issue.labels || []) };
    },
    async report(id) {
      const rep = auditReport(await store.loadState(), id);
      return rep ? { ok: true, report: rep } : { ok: false, errors: [`unknown decision ${id}`] };
    },
  };
}

const toList = (v) => (Array.isArray(v) ? v : String(v || '').split(',').map((x) => x.trim()).filter(Boolean));

export function toRegulatedText(res) {
  if (!res.ok) return `Refused: ${res.errors.join('; ')}`;
  if (res.report) {
    const r = res.report;
    const t = r.trail.ok ? `trail verified (${r.trail.entries} entries)` : `TRAIL BROKEN at entry ${r.trail.brokenAt}`;
    return `${r.id} ${r.title} [${r.status}, ${r.riskClass} risk, ${r.regulationRef}]\nApprovals: ${r.approvals.map((a) => a.by).join(', ') || 'none'}\nEvents: ${r.events.map((e) => e.action).join(' > ')}\n${t}`;
  }
  if (res.impact) {
    const line = (h) => `- ${h.decision.id} ${h.decision.title} (${h.decision.regulationRef})`;
    const { effective, pending } = res.impact;
    return `Change impact for ${res.issue.key}:\nEffective:\n${effective.map(line).join('\n') || '- none'}\nPending approval (not yet in force):\n${pending.map(line).join('\n') || '- none'}`;
  }
  const d = res.decision;
  return `${d.id} is ${d.status}; approvals ${d.approvals.length}/${d.riskClass === 'high' ? 2 : 1}`;
}
