// Handlers for regulated change control. Same functions serve the Rovo agent, rovo:mcp tools and the UI.
// The actor always comes from the platform identity, never from caller input, so "approve as someone else" is not possible.
// Approval itself is offered only on the Jira page (a person presses Approve); see manifest.yml (12/7 security review).
import { propose, approve, impactCheck, auditReport, verifyTrail, appendEntry } from './audit.js';
import { findRelevant } from '../core/ledger.js';
import { REQUIRED_APPROVALS } from './glossary.js';
import { mutateVersioned } from '../core/mutate.js';
import { UNTRUSTED_NOTE, q, safeText } from '../core/safe.js';
import { sourcePageOf, visibleTo } from '../handlers.js';

// One wording everywhere (page, panel, agent): a change is "pending approval" until it is "in force".
export const STATUS_LABEL = { proposed: 'pending approval', active: 'in force', superseded: 'replaced' };
export const label = (s) => STATUS_LABEL[s] || s;
export const RECEIPT_WINDOW_MS = 10 * 60 * 1000;

// opts.names(ids) -> Map(id -> display name) (Jira user API as the caller); opts.canReadPage for Confluence-derived decisions.
export function makeRegulatedHandlers(store, fetchIssue, clock = () => new Date().toISOString(), opts = {}) {
  const { names = async () => new Map(), canReadPage } = opts;
  // load -> change -> save only if nobody saved in between; otherwise read again (up to 5 times).
  const mutate = (fn) => mutateVersioned(store.loadStateVersioned, store.saveStateIfUnchanged, (state) => {
    const r = fn(state);
    return r.ok ? { ok: true, next: r.state, state: r.state } : r;
  });
  const need = (actor) => (actor ? null : { ok: false, errors: ['caller identity is missing; nothing was changed'] });
  // The decision a change replaces, only if this caller may see it (a Confluence-derived one needs page access).
  const visibleDecision = async (id) => {
    if (!id || !store.loadAll) return null;
    const d = (await store.loadAll()).find((x) => x.id === id);
    if (!d) return null;
    return (await visibleTo([d], canReadPage)).length ? d : null;
  };
  const nameList = async (ids) => {
    const m = await names([...new Set(ids.filter(Boolean))]).catch(() => new Map());
    return (id) => m.get(id) || 'an Atlassian user';
  };
  // Once a change is in force, the decision it names is marked replaced by it (in the decision ledger).
  const retire = async (change) => {
    if (!change.replaces || !store.loadAllVersioned) return null;
    const r = await mutateVersioned(store.loadAllVersioned, store.saveAllIfUnchanged, (all) => {
      const old = all.find((x) => x.id === change.replaces);
      if (!old || old.status !== 'active') return { ok: true };
      return { ok: true, next: all.map((x) => (x.id === old.id ? { ...x, status: 'superseded', supersededBy: change.id } : x)) };
    });
    return r.ok ? change.replaces : null;
  };
  const self = {
    async propose(input, actor) {
      const e = need(actor); if (e) return e;
      const replaces = input.replaces ? String(input.replaces).trim() : '';
      if (replaces) {
        const d = await visibleDecision(replaces);
        if (!d) return { ok: false, errors: [`unknown decision ${safeText(replaces, 80)}`] };
        if (d.status !== 'active') return { ok: false, errors: [`decision ${d.id} is ${d.status}; only an active decision can be replaced`] };
      }
      const r = await mutate((s) => propose(s, { ...input, replaces: replaces || null, scope: toList(input.scope), proposer: actor }, clock()));
      return r.ok ? { ok: true, decision: r.state.decisions.at(-1) } : r;
    },
    async approve(id, actor, comment) {
      const e = need(actor); if (e) return e;
      const r = await mutate((s) => approve(s, id, actor, clock(), comment || ''));
      if (!r.ok) return r;
      const decision = r.state.decisions.find((d) => d.id === id);
      const replaced = decision.status === 'active' ? await retire(decision) : null;
      return { ok: true, decision, replaced };
    },
    async impact(issueKey) {
      const issue = await fetchIssue(issueKey);
      if (!issue) return { ok: false, errors: [`issue ${issueKey} not found or not visible to you`] };
      const state = await store.loadState();
      return { ok: true, issue: { key: issueKey, summary: issue.summary }, impact: impactCheck(state, `${issue.summary}\n${issue.description || ''}`, issue.labels || []) };
    },
    async report(id) {
      const rep = auditReport(await store.loadState(), id);
      if (!rep) return { ok: false, errors: [`unknown decision ${id}`] };
      const nm = await nameList(rep.approvals.map((a) => a.by));
      return { ok: true, report: { ...rep, approvals: rep.approvals.map((a) => ({ ...a, by: nm(a.by) })), events: rep.events.map((x) => ({ action: x.action })) } };
    },
    // Preflight (12/7): an agent states what it is about to do on an issue. The plan and the issue are checked
    // against active decisions, replaced decisions and changes waiting for approval. The verdict is "clear" or
    // "ask a person", and a receipt (who, which issue, verdict, which decisions) is appended to the hash chain.
    async preflight(issueKey, plan, actor, via = 'agent') {
      const e = need(actor); if (e) return e;
      const planText = String(plan || '').trim();
      if (planText.length < 5) return { ok: false, errors: ['plannedAction is required'] };
      const issue = await fetchIssue(issueKey);
      if (!issue) return { ok: false, errors: [`issue ${issueKey} not found or not visible to you`] };
      const text = `${planText}\n${issue.summary}\n${issue.description || ''}`;
      const ledger = store.loadAll ? await visibleTo(await store.loadAll(), canReadPage) : [];
      const state0 = await store.loadState();
      const opts = { relative: 0, limit: Infinity };
      const active = findRelevant(ledger, planText, [], opts).map((h) => h.decision);
      const replaced = findRelevant(ledger.filter((d) => d.status === 'superseded').map((d) => ({ ...d, status: 'active' })), text, [], opts)
        .map((h) => ({ ...h.decision, status: 'superseded' }));
      // Change control is matched on the same text and labels as the drift check, over every status (12/7 review:
      // a pending, in-force or replaced regulated change that the work touches always needs a person).
      const cc = findRelevant(state0.decisions.map((d) => ({ ...d, ccStatus: d.status, status: 'active' })), text, issue.labels || [], opts)
        .map((h) => ({ ...h.decision, status: h.decision.ccStatus }));
      const byId = new Map([...ledger, ...state0.decisions].map((d) => [d.id, d]));
      const reasons = [
        ...replaced.map((d) => { const by = byId.get(d.supersededBy); return { kind: 'replaced', id: d.id, title: d.title, by: by ? { id: by.id, title: by.title } : null }; }),
        ...cc.map((d) => ({ kind: d.status === 'proposed' ? 'pending' : 'change', id: d.id, title: d.title, status: d.status })),
        ...active.map((d) => ({ kind: 'active', id: d.id, title: d.title })),
      ];
      const verdict = replaced.length || cc.length ? 'ask a person' : 'clear';
      // The receipt names the issue by the key Jira returned, in its own namespace (never a change id).
      const key = String(issue.key || issueKey).toUpperCase();
      const ref = `issue:${key}`;
      const at = clock();
      // A read-only check must not grow the shared trail without limit: the same person on the same issue gets
      // at most one new receipt per RECEIPT_WINDOW_MS; within that window the latest receipt is returned again.
      const recent = (s) => [...s.trail].reverse().find((x) => x.action === 'preflight' && x.decisionId === ref && x.actor === actor
        && Date.parse(at) - Date.parse(x.at) < RECEIPT_WINDOW_MS);
      let reused = false;
      const r = await mutate((s) => {
        const prev = recent(s);
        if (prev) { reused = true; return { ok: true, state: s }; }
        return { ok: true, state: { ...s, trail: appendEntry(s.trail, { action: 'preflight', decisionId: ref, actor, at,
          detail: { via, verdict, plan: planText.slice(0, 200), decisions: reasons.map((x) => x.id) } }) } };
      });
      if (!r.ok) return r;
      const entry = reused ? recent(r.state) : r.state.trail.at(-1);
      return { ok: true, issue: { key }, verdict, reasons, reused, receipt: { seq: entry.seq, hash: entry.hash.slice(0, 12), at: entry.at } };
    },
    // Receipts of agent preflight checks on one issue, newest first, for the issue panel (names, not account ids).
    async receipts(issueKey, limit = 3) {
      const state = await store.loadState();
      const ref = `issue:${String(issueKey).toUpperCase()}`;
      const rows = state.trail.filter((x) => x.action === 'preflight' && x.decisionId === ref).slice(-limit).reverse();
      const nm = await nameList(rows.map((x) => x.actor));
      return { ok: true, receipts: rows.map((x) => ({ seq: x.seq, hash: x.hash.slice(0, 12), at: x.at, by: nm(x.actor), via: x.detail.via, verdict: x.detail.verdict, decisions: x.detail.decisions || [] })) };
    },
    // Recompute the whole hash chain now, for the Verify button on the Jira page.
    async verify() {
      const state = await store.loadState();
      return { ok: true, trail: verifyTrail(state.trail) };
    },
    // Rows for the page and the panel. Account ids are not sent to the page: names come from the Jira user API.
    async rows(decisions, viewer) {
      const nm = await nameList(decisions.flatMap((d) => [d.proposer, ...(d.approvals || []).map((a) => a.by)]));
      // The replaced decision is shown (id and title) only to people who can see it; otherwise nothing is said.
      const replacedTitles = new Map();
      for (const d of decisions) {
        if (d.replaces && !replacedTitles.has(d.replaces)) {
          const old = await visibleDecision(d.replaces);
          replacedTitles.set(d.replaces, old ? old.title : null);
        }
      }
      const seen = (d) => (d.replaces && replacedTitles.get(d.replaces) ? d.replaces : null);
      return decisions.map((d) => {
        const approved = (d.approvals || []).some((a) => a.by === viewer);
        return {
          id: d.id, title: d.title, status: d.status, statusLabel: label(d.status), riskClass: d.riskClass, regulationRef: d.regulationRef,
          have: (d.approvals || []).length, need: REQUIRED_APPROVALS[d.riskClass] || 1,
          mine: !!viewer && d.proposer === viewer, approvedByYou: approved,
          proposedBy: nm(d.proposer), approvedBy: (d.approvals || []).map((a) => nm(a.by)),
          replaces: seen(d), replacesTitle: seen(d) ? replacedTitles.get(d.replaces) : null,
          canApprove: !!viewer && d.status === 'proposed' && d.proposer !== viewer && !approved,
          createdAt: d.createdAt,
        };
      });
    },
    // Change-control list for the Jira page.
    async changes(viewer) {
      const state = await store.loadState();
      const rows = await self.rows(state.decisions, viewer);
      return { ok: true, changes: rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) };
    },
    // Issue panel: changes that touch this issue, split into in force and waiting for approval.
    async issueChanges(issueKey, viewer) {
      const r = await self.impact(issueKey);
      if (!r.ok) return r;
      const eff = await self.rows(r.impact.effective.map((h) => h.decision), viewer);
      const pen = await self.rows(r.impact.pending.map((h) => h.decision), viewer);
      return { ok: true, effective: eff, pending: pen };
    },
  };
  return self;
}

const toList = (v) => (Array.isArray(v) ? v : String(v || '').split(',').map((x) => x.trim()).filter(Boolean));

// Agent text. Ids, statuses and counts are written by the app; titles, references and names are typed by
// users, so they are quoted, cleaned and preceded by the untrusted-data notice.
export function toRegulatedText(res) {
  if (!res.ok) return `Refused: ${res.errors.map((e) => safeText(e, 200)).join('; ')}`;
  if (res.report) {
    const r = res.report;
    const t = r.trail.ok ? `trail verified (${r.trail.entries} entries)` : `TRAIL BROKEN at entry ${r.trail.brokenAt}`;
    return `${UNTRUSTED_NOTE}\n- id=${safeText(r.id, 30)} status=${safeText(label(r.status), 30)} risk=${safeText(r.riskClass, 10)} ${q('title', r.title, 200)} ${q('reference', r.regulationRef, 120)}\nApproved by: ${r.approvals.length ? r.approvals.map((a) => q('name', a.by, 80)).join(', ') : 'nobody yet'}\nEvents: ${r.events.map((e) => safeText(e.action, 20)).join(' > ')}\n${t}`;
  }
  if (res.impact) {
    const line = (h) => `- id=${safeText(h.decision.id, 30)} ${q('title', h.decision.title, 200)} ${q('reference', h.decision.regulationRef, 120)}`;
    const { effective, pending } = res.impact;
    return `${UNTRUSTED_NOTE}\nChange impact for ${safeText(res.issue.key, 30)}:\nIn force:\n${effective.map(line).join('\n') || '- none'}\nPending approval (not yet in force):\n${pending.map(line).join('\n') || '- none'}`;
  }
  if (res.verdict) {
    const line = (x) => x.kind === 'replaced'
      ? `- follows replaced decision \`${safeText(x.id, 60)}\` ${q('title', x.title, 200)}${x.by ? `, replaced by \`${safeText(x.by.id, 60)}\` ${q('title', x.by.title, 200)}` : ''}`
      : x.kind === 'pending' ? `- touches change \`${safeText(x.id, 60)}\` ${q('title', x.title, 200)} that is waiting for approval`
      : x.kind === 'change' ? `- touches regulated change \`${safeText(x.id, 60)}\` ${q('title', x.title, 200)} (${safeText(label(x.status), 30)})`
      : `- applies: decision \`${safeText(x.id, 60)}\` ${q('title', x.title, 200)}`;
    return `${UNTRUSTED_NOTE}\nPreflight for ${safeText(res.issue.key, 30)}: ${res.verdict === 'clear' ? 'CLEAR' : 'ASK A PERSON before acting'}\n${res.reasons.map(line).join('\n') || '- no recorded decision touches this plan'}\nReceipt #${res.receipt.seq} (${safeText(res.receipt.hash, 12)}) ${res.reused ? 'already in the audit trail from a check in the last 10 minutes' : 'written to the audit trail'}.`;
  }
  const d = res.decision;
  return `${safeText(d.id, 30)} is ${safeText(label(d.status), 30)}; approvals ${d.approvals.length}/${REQUIRED_APPROVALS[d.riskClass] || 1}${d.replaces ? `; replaces ${safeText(d.replaces, 80)} once in force` : ''}`;
}
