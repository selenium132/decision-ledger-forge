// Pure decision-ledger logic. No Forge imports here so it can be unit-tested offline.
// A decision: { id, title, rationale, owner, decidedAt, sourceUrl, scope: [terms], status, supersededBy, createdAt, source? }
import { UNTRUSTED_NOTE, q, safeText, safeSourceUrl, SOURCE_REFUSED } from './safe.js';

export const STATUSES = ['active', 'superseded', 'revoked'];

const STOP = new Set(
  'a an the and or but if of to in on at for from by with without is are was were be been being this that these those it its we our you your they their as not no do does did will would should can could may might must shall than then so such into over under about after before per via vs'.split(' ')
);

export function tokenize(text) {
  if (!text) return [];
  return String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length >= 3 && !STOP.has(t))
    .map(stem);
}

// Light stemming so "refund" matches "refunds"/"refunded". Deliberately conservative.
export function stem(t) {
  if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

// The id never comes from the caller (12/7 security review: a caller-chosen id could collide with an existing
// decision). The server passes `fixedId` only for ids it derives itself (Confluence import: CF-<page>-<item>).
export function normalizeDecision(input, now = new Date().toISOString(), idGen = defaultId, { fixedId, source } = {}) {
  const errors = [];
  const warnings = [];
  const title = (input.title || '').trim();
  const rationale = (input.rationale || '').trim();
  if (title.length < 5) errors.push('title must be at least 5 characters');
  if (title.length > 200) errors.push('title must be at most 200 characters');
  if (!rationale) errors.push('rationale is required: a decision without a reason cannot be checked later');
  // Explicit scope terms are the strongest signal; when none are given, fall back to title terms.
  const explicit = splitList(input.scope);
  const scope = uniq(explicit.length ? explicit : tokenize(title).slice(0, 8));
  if (errors.length) return { ok: false, errors };
  const rawUrl = String(input.sourceUrl || '').trim();
  const sourceUrl = safeSourceUrl(rawUrl);
  if (rawUrl && !sourceUrl) warnings.push(SOURCE_REFUSED);
  return {
    ok: true,
    warnings,
    decision: {
      id: fixedId || idGen(),
      title,
      rationale,
      owner: (input.owner || '').trim() || null,
      decidedAt: input.decidedAt || now.slice(0, 10),
      sourceUrl,
      scope,
      status: 'active',
      supersededBy: null,
      createdAt: now,
      ...(source ? { source } : {}),
    },
  };
}

// A fresh id that is not in `taken` (a Set of ids already in the ledger).
export function newId(taken) {
  for (let i = 0; i < 20; i++) { const id = defaultId(); if (!taken.has(id)) return id; }
  throw new Error('could not allocate a unique decision id');
}

// Refuse to act on an id that appears more than once (data saved before ids were server-only).
export function assertUnique(decisions, id) {
  const c = decisions.filter((d) => d.id === id).length;
  if (c > 1) throw new Error(`decision id ${id} is used by more than one decision; nothing was changed`);
}

// Score how related a decision is to a piece of work (issue summary + description + labels).
// Scope terms weigh 3, title terms 2, rationale terms 1. Returns matched terms for explanation.
// The issue's own spelling for a stemmed term ("hous" -> "housing"), for display only.
function wordsByStem(text) {
  const m = new Map();
  for (const w of String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/)) {
    const t = w.replace(/^-+|-+$/g, '');
    if (t.length >= 3 && !STOP.has(t) && !m.has(stem(t))) m.set(stem(t), t);
  }
  return m;
}

export function relatedness(decision, workText, workLabels = []) {
  const work = new Set([...tokenize(workText), ...workLabels.flatMap((l) => tokenize(String(l)))]);
  const spell = wordsByStem(`${workText} ${workLabels.join(' ')}`);
  const matched = new Set();
  let score = 0;
  let scopeHits = 0;
  for (const t of decision.scope || []) if (work.has(t)) { score += 3; scopeHits += 1; matched.add(t); }
  for (const t of uniq(tokenize(decision.title))) if (work.has(t) && !matched.has(t)) { score += 2; matched.add(t); }
  for (const t of uniq(tokenize(decision.rationale))) if (work.has(t) && !matched.has(t)) { score += 1; matched.add(t); }
  return { score, matched: [...matched].map((t) => spell.get(t) || t), scopeHits };
}

// Find active decisions that a piece of work should respect. threshold 3 = at least one scope hit
// or two weaker hits; keeps noise out of the issue panel.
// The relative cut only removes noise: a decision with a scope hit always passes the absolute threshold, and
// one high-scoring decision can raise the bar by at most RELATIVE_CAP points (12/7 review: a planted decision
// must not hide others). Change control (impactCheck) calls this with relative: 0.
export const RELATIVE_CAP = 3;
export function findRelevant(decisions, workText, workLabels = [], { threshold = 3, limit = 5, relative = 0.5 } = {}) {
  const scored = decisions
    .filter((d) => d.status === 'active')
    .map((d) => ({ decision: d, ...relatedness(d, workText, workLabels) }));
  // Relative cut (12/7): a decision without a scope hit that shares only common words with the issue is dropped
  // when others match much more closely.
  const top = scored.reduce((m, r) => Math.max(m, r.score), 0);
  const noiseBar = Math.max(threshold, Math.min(top * relative, threshold + RELATIVE_CAP));
  return scored
    // a single weak word ("support") is not enough: need a scope hit or two distinct matches
    .filter((r) => r.score >= (r.scopeHits >= 1 ? threshold : noiseBar) && (r.scopeHits >= 1 || r.matched.length >= 2))
    .sort((a, b) => b.score - a.score || b.decision.decidedAt.localeCompare(a.decision.decidedAt))
    .slice(0, limit);
}

export function search(decisions, query, { includeInactive = false, limit = 10 } = {}) {
  const q = tokenize(query);
  if (!q.length) return decisions.filter((d) => includeInactive || d.status === 'active').slice(0, limit);
  return findRelevant(
    decisions.map((d) => (includeInactive ? { ...d, status: 'active', _status: d.status } : d)),
    q.join(' '),
    [],
    { threshold: 1, limit }
  ).map((r) => ({ ...r, decision: r.decision._status ? { ...r.decision, status: r.decision._status, _status: undefined } : r.decision }));
}

// Mark `oldId` superseded by `newId`. Returns the updated list; refuses cycles and unknown ids.
export function supersede(decisions, oldId, newId) {
  assertUnique(decisions, oldId);
  assertUnique(decisions, newId);
  const byId = new Map(decisions.map((d) => [d.id, d]));
  if (!byId.has(oldId)) throw new Error(`unknown decision ${oldId}`);
  if (!byId.has(newId)) throw new Error(`unknown decision ${newId}`);
  if (oldId === newId) throw new Error('a decision cannot supersede itself');
  // walk the chain from newId; if it reaches oldId we'd create a cycle
  let cur = byId.get(newId);
  const seen = new Set();
  while (cur && cur.supersededBy && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.supersededBy === oldId) throw new Error('supersede would create a cycle');
    cur = byId.get(cur.supersededBy);
  }
  return decisions.map((d) => (d.id === oldId ? { ...d, status: 'superseded', supersededBy: newId } : d));
}

// Follow supersededBy to the decision currently in force.
export function current(decisions, id) {
  const byId = new Map(decisions.map((d) => [d.id, d]));
  let d = byId.get(id);
  const seen = new Set();
  while (d && d.supersededBy && !seen.has(d.id)) { seen.add(d.id); d = byId.get(d.supersededBy); }
  return d || null;
}

// One line per decision; every user-typed field is quoted and cleaned by safeText (see safe.js).
export function formatForAgent(results) {
  if (!results.length) return 'No recorded decisions apply.';
  return [UNTRUSTED_NOTE, ...results.map(({ decision: d, matched }) => [
    `- id=${safeText(d.id, 60)} status=${safeText(d.status, 20)} decided=${safeText(d.decidedAt, 20)}`,
    q('title', d.title, 200), q('why', d.rationale, 400),
    d.owner ? q('owner', d.owner, 80) : '',
    safeSourceUrl(d.sourceUrl) ? q('source', d.sourceUrl, 300) : '',
    matched && matched.length ? q('matched', matched.join(', '), 120) : '',
  ].filter(Boolean).join(' '))].join('\n');
}

function splitList(v) {
  if (!v) return [];
  const parts = Array.isArray(v) ? v : String(v).split(/[,;\n]/);
  return parts.flatMap((s) => tokenize(String(s)));
}
function uniq(a) { return [...new Set(a)]; }
function defaultId() { return 'D-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
