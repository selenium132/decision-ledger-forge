import { createHash } from 'node:crypto';
import { REQUIRED_APPROVALS, RISK_CLASSES } from './glossary.js';
import { findRelevant } from '../core/ledger.js';
import { safeSourceUrl } from '../core/safe.js';

// Change ids are always assigned here (12/7 security review: a caller-chosen id, or "count + 1" after a gap,
// could repeat an existing id and let approvals land on the wrong change). Next number after the highest CC id.
export function nextChangeId(decisions) {
  const taken = new Set(decisions.map((d) => d.id));
  let n = decisions.reduce((m, d) => { const x = /^CC-(\d+)$/.exec(String(d.id)); return x ? Math.max(m, Number(x[1])) : m; }, 0) + 1;
  while (taken.has(`CC-${String(n).padStart(3, '0')}`)) n += 1;
  return `CC-${String(n).padStart(3, '0')}`;
}
// One decision by id, or an error when the id is missing or used more than once (data from before 12/7).
function one(decisions, id) {
  const m = decisions.filter((x) => x.id === id);
  if (!m.length) return { error: `unknown decision ${id}` };
  if (m.length > 1) return { error: `decision id ${id} is used by more than one decision; nothing was changed` };
  return { d: m[0] };
}

// Append-only audit trail: each entry carries the hash of the previous one, so editing history is detectable.
const h = (s) => createHash('sha256').update(s).digest('hex');
// Canonical JSON: keys sorted, undefined dropped. The hash must not depend on object key order, because the
// store (Forge KVS) does not keep it (12/7: an untouched trail was reported as broken at entry 1).
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`
  : JSON.stringify(v));
const GENESIS = '0'.repeat(64);

export function appendEntry(trail, { action, decisionId, actor, at, detail = {} }) {
  if (!actor) throw new Error('actor is required for every audit entry');
  const prev = trail.length ? trail[trail.length - 1].hash : GENESIS;
  const body = canon({ seq: trail.length + 1, action, decisionId, actor, at, detail, prev });
  return [...trail, { seq: trail.length + 1, action, decisionId, actor, at, detail, prev, hash: h(body) }];
}

export function verifyTrail(trail) {
  let prev = GENESIS;
  for (const [i, e] of trail.entries()) {
    const body = canon({ seq: i + 1, action: e.action, decisionId: e.decisionId, actor: e.actor, at: e.at, detail: e.detail, prev });
    if (e.prev !== prev || e.hash !== h(body)) return { ok: false, brokenAt: i + 1, entry: { action: String(e.action || ''), decisionId: String(e.decisionId || '') } };
    prev = e.hash;
  }
  return { ok: true, entries: trail.length };
}

// A change decision starts as 'proposed' and becomes 'effective' only after enough approvals by people other than the proposer.
export function propose(state, input, now) {
  const errors = [];
  if (!input.title || input.title.trim().length < 5) errors.push('title is required');
  if (!input.rationale || !input.rationale.trim()) errors.push('rationale is required');
  if (!RISK_CLASSES.includes(input.riskClass)) errors.push('riskClass must be low, medium or high');
  if (!input.regulationRef || !input.regulationRef.trim()) errors.push('regulationRef is required (clause, SOP or control id)');
  if (!input.proposer) errors.push('proposer is required');
  if (errors.length) return { ok: false, errors };
  const id = nextChangeId(state.decisions);
  const decision = {
    id, title: input.title.trim(), rationale: input.rationale.trim(), owner: input.proposer,
    decidedAt: now.slice(0, 10), sourceUrl: safeSourceUrl(input.sourceUrl),
    scope: input.scope || [], riskClass: input.riskClass, regulationRef: input.regulationRef.trim(),
    proposer: input.proposer, approvals: [], status: 'proposed', supersededBy: null, createdAt: now,
    replaces: input.replaces ? String(input.replaces).trim().slice(0, 80) : null,
  };
  return { ok: true, state: { decisions: [...state.decisions, decision], trail: appendEntry(state.trail, { action: 'propose', decisionId: id, actor: input.proposer, at: now, detail: { riskClass: input.riskClass, regulationRef: decision.regulationRef, ...(decision.replaces ? { replaces: decision.replaces } : {}) } }) } };
}

export function approve(state, id, approver, now, comment = '') {
  const { d, error } = one(state.decisions, id);
  if (error) return { ok: false, errors: [error] };
  if (d.status !== 'proposed') return { ok: false, errors: [`decision ${id} is ${d.status}, not proposed`] };
  if (approver === d.proposer) return { ok: false, errors: ['the proposer cannot approve their own change'] };
  if (d.approvals.some((a) => a.by === approver)) return { ok: false, errors: [`you already approved ${id}`] };
  const approvals = [...d.approvals, { by: approver, at: now, comment }];
  const effective = approvals.length >= REQUIRED_APPROVALS[d.riskClass];
  const upd = { ...d, approvals, status: effective ? 'active' : 'proposed' };
  let trail = appendEntry(state.trail, { action: 'approve', decisionId: id, actor: approver, at: now, detail: { comment, have: approvals.length, need: REQUIRED_APPROVALS[d.riskClass] } });
  if (effective) trail = appendEntry(trail, { action: 'effective', decisionId: id, actor: approver, at: now });
  return { ok: true, state: { decisions: state.decisions.map((x) => (x.id === id ? upd : x)), trail } };
}

export function supersedeApproved(state, oldId, newId, actor, now) {
  const a = one(state.decisions, oldId);
  const b = one(state.decisions, newId);
  if (a.error || b.error) return { ok: false, errors: [a.error || b.error] };
  const o = a.d;
  const n = b.d;
  if (n.status !== 'active') return { ok: false, errors: ['the replacing decision must be effective (fully approved) first'] };
  if (o.status !== 'active') return { ok: false, errors: [`decision ${oldId} is ${o.status}`] };
  return { ok: true, state: {
    decisions: state.decisions.map((x) => (x.id === oldId ? { ...x, status: 'superseded', supersededBy: newId } : x)),
    trail: appendEntry(state.trail, { action: 'supersede', decisionId: oldId, actor, at: now, detail: { by: newId } }),
  } };
}

// Change-impact check: which effective decisions does a proposed work item touch? Pending ones are reported separately.
// No relative cut and no count limit (12/7 review): every change that matches is reported, so many weak decisions cannot push a relevant one out.
export function impactCheck(state, workText, labels = []) {
  const effective = findRelevant(state.decisions, workText, labels, { relative: 0, limit: Infinity });
  const pending = findRelevant(state.decisions.map((d) => (d.status === 'proposed' ? { ...d, status: 'active' } : { ...d, status: 'x' })), workText, labels, { relative: 0, limit: Infinity });
  return { effective, pending: pending.filter((p) => state.decisions.find((d) => d.id === p.decision.id).status === 'proposed') };
}

export function auditReport(state, id) {
  const d = state.decisions.find((x) => x.id === id);
  if (!d) return null;
  const events = state.trail.filter((e) => e.decisionId === id);
  return { id, title: d.title, status: d.status, riskClass: d.riskClass, regulationRef: d.regulationRef, approvals: d.approvals, events, trail: verifyTrail(state.trail) };
}
