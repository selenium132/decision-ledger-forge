// Handlers for regulated change control. Same functions serve the Rovo agent, rovo:mcp tools and the UI.
// The actor always comes from the platform identity, never from caller input, so "approve as someone else" is not possible.
// Approval itself is offered only on the Jira page (a person presses Approve); see manifest.yml (12/7 security review).
import { propose, approve, impactCheck, auditReport } from './audit.js';
import { REQUIRED_APPROVALS } from './glossary.js';
import { mutateVersioned } from '../core/mutate.js';
import { UNTRUSTED_NOTE, q, safeText } from '../core/safe.js';

export function makeRegulatedHandlers(store, fetchIssue, clock = () => new Date().toISOString()) {
  // load -> change -> save only if nobody saved in between; otherwise read again (up to 5 times).
  const mutate = (fn) => mutateVersioned(store.loadStateVersioned, store.saveStateIfUnchanged, (state) => {
    const r = fn(state);
    return r.ok ? { ok: true, next: r.state, state: r.state } : r;
  });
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
    // Issue panel: changes that touch this issue, split into in force and waiting for approval, with counts.
    async issueChanges(issueKey) {
      const r = await this.impact(issueKey);
      if (!r.ok) return r;
      const row = (h) => {
        const d = h.decision;
        return { id: d.id, title: d.title, riskClass: d.riskClass, regulationRef: d.regulationRef,
          have: (d.approvals || []).length, need: REQUIRED_APPROVALS[d.riskClass] || 1 };
      };
      return { ok: true, effective: r.impact.effective.map(row), pending: r.impact.pending.map(row) };
    },
    async report(id) {
      const rep = auditReport(await store.loadState(), id);
      return rep ? { ok: true, report: rep } : { ok: false, errors: [`unknown decision ${id}`] };
    },
    // Change-control list for the Jira page. Account ids are not sent to the page: the viewer sees "you" or not.
    async changes(viewer) {
      const state = await store.loadState();
      const rows = state.decisions.map((d) => {
        const need = REQUIRED_APPROVALS[d.riskClass] || 1;
        const approved = (d.approvals || []).some((a) => a.by === viewer);
        return {
          id: d.id, title: d.title, status: d.status, riskClass: d.riskClass, regulationRef: d.regulationRef,
          have: (d.approvals || []).length, need, mine: !!viewer && d.proposer === viewer, approvedByYou: approved,
          canApprove: !!viewer && d.status === 'proposed' && d.proposer !== viewer && !approved,
          createdAt: d.createdAt,
        };
      }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return { ok: true, changes: rows };
    },
  };
}

const toList = (v) => (Array.isArray(v) ? v : String(v || '').split(',').map((x) => x.trim()).filter(Boolean));

// Agent text. Ids, statuses and counts are written by the app; titles and references are typed by users,
// so they are quoted, cleaned and preceded by the untrusted-data notice.
export function toRegulatedText(res) {
  if (!res.ok) return `Refused: ${res.errors.map((e) => safeText(e, 200)).join('; ')}`;
  if (res.report) {
    const r = res.report;
    const t = r.trail.ok ? `trail verified (${r.trail.entries} entries)` : `TRAIL BROKEN at entry ${r.trail.brokenAt}`;
    return `${UNTRUSTED_NOTE}\n- id=${safeText(r.id, 30)} status=${safeText(r.status, 20)} risk=${safeText(r.riskClass, 10)} ${q('title', r.title, 200)} ${q('reference', r.regulationRef, 120)}\nApprovals: ${r.approvals.length ? r.approvals.map((a) => safeText(a.by, 80)).join(', ') : 'none'}\nEvents: ${r.events.map((e) => safeText(e.action, 20)).join(' > ')}\n${t}`;
  }
  if (res.impact) {
    const line = (h) => `- id=${safeText(h.decision.id, 30)} ${q('title', h.decision.title, 200)} ${q('reference', h.decision.regulationRef, 120)}`;
    const { effective, pending } = res.impact;
    return `${UNTRUSTED_NOTE}\nChange impact for ${safeText(res.issue.key, 30)}:\nEffective:\n${effective.map(line).join('\n') || '- none'}\nPending approval (not yet in force):\n${pending.map(line).join('\n') || '- none'}`;
  }
  const d = res.decision;
  return `${safeText(d.id, 30)} is ${safeText(d.status, 20)}; approvals ${d.approvals.length}/${REQUIRED_APPROVALS[d.riskClass] || 1}`;
}
