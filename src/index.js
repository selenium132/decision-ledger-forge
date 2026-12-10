// Forge entry points: Rovo actions (also MCP tools) and the UI Kit resolver.
// Named imports only: in a type=module package the bundler gives CommonJS default imports as the
// namespace object ("resolver_out_namespaceObject is not a constructor", seen on the first deploy).
import { asUser, route } from '@forge/api';
import { makeResolver } from '@forge/resolver';
import * as store from './store.js';
import { makeHandlers, toAgentText } from './handlers.js';
import { makeRegulatedHandlers, toRegulatedText } from './regulated/handlers.js';
import { makeConfluenceHandlers } from './confluence/handlers.js';

async function fetchIssue(issueKey) {
  // asUser: the caller only sees decisions checked against issues they can read
  const res = await asUser()
    .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description,labels`);
  if (!res.ok) return null;
  const j = await res.json();
  return {
    key: j.key,
    summary: j.fields.summary,
    description: adfToText(j.fields.description),
    labels: j.fields.labels || [],
  };
}

// Open issues the caller can read, newest change first (read as the user). Used by the drift scan on the Jira page.
async function searchOpenIssues(limit) {
  const jql = 'statusCategory != Done ORDER BY updated DESC'; // route`` encodes interpolated values
  const res = await asUser().requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=summary,description,labels&maxResults=${Math.min(Number(limit) || 50, 100)}`);
  if (!res.ok) return [];
  const j = await res.json();
  return (j.issues || []).map((i) => ({ key: i.key, summary: i.fields.summary, description: adfToText(i.fields.description), labels: i.fields.labels || [] }));
}

function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  return (node.content || []).map(adfToText).join(' ');
}

// Confluence page for the import. Read as the signed-in user, so only pages they can open can be imported.
async function fetchConfluencePage(id) {
  const res = await asUser().requestConfluence(route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format`);
  if (!res.ok) return null;
  const page = await res.json();
  try {
    const sp = await asUser().requestConfluence(route`/wiki/api/v2/spaces/${page.spaceId}`);
    if (sp.ok) page.spaceName = (await sp.json()).name;
  } catch { /* owner stays empty */ }
  return page;
}

// Can the caller read this Confluence page? Decisions imported from a page are shown only to people who can
// read it (12/7 security review). Asked as the user; anything but a 2xx answer counts as "no".
async function canReadPage(id) {
  try {
    const res = await asUser().requestConfluence(route`/wiki/api/v2/pages/${id}`);
    return res.ok;
  } catch {
    return false;
  }
}

const h = makeHandlers(store, fetchIssue, { canReadPage });
const cf = makeConfluenceHandlers(store, fetchConfluencePage);
// Display names for account ids, read as the caller. Ids that cannot be read come back without a name.
async function names(ids) {
  const out = new Map();
  await Promise.all(ids.map(async (id) => {
    try {
      const res = await asUser().requestJira(route`/rest/api/3/user?accountId=${id}`);
      if (res.ok) { const j = await res.json(); if (j.displayName) out.set(id, String(j.displayName).slice(0, 80)); }
    } catch { /* unnamed */ }
  }));
  return out;
}

const rg = makeRegulatedHandlers(store, fetchIssue, undefined, { names, canReadPage });
// Test switch for the demo video only: set with `forge variables set -e development DEMO_TAMPER on`.
// It overwrites one stored audit entry so the Verify button can be seen to catch an edit. Off everywhere else.
const tamperOn = () => process.env.DEMO_TAMPER === 'on';
async function testTamper() {
  if (!tamperOn()) return { ok: false, errors: ['not available'] };
  const { rev, data } = await store.loadStateVersioned();
  if (!data.trail || data.trail.length < 2) return { ok: false, errors: ['the trail needs two entries'] };
  const trail = data.trail.map((e, i) => (i === 1 ? { ...e, detail: { ...e.detail, comment: 'edited directly in storage' } } : e));
  const saved = await store.saveStateIfUnchanged(rev, { ...data, trail });
  return saved ? { ok: true } : { ok: false, errors: ['try again'] };
}
// Rovo passes the caller in the second argument; it is the only source of the actor.
const actorOf = (ctx) => ctx?.principal?.accountId || null;

// --- Rovo actions / MCP tools -------------------------------------------------
export const recordDecision = async (p) => toAgentText(await h.record(p));
export const checkIssue = async (p) => toAgentText(await h.check(p.issueKey || p.context?.jira?.issueKey));
export const findDecisions = async (p) => toAgentText(await h.find(p.query, !!p.includeHistory));
export const supersedeDecision = async (p) => toAgentText(await h.supersede(p.oldId, p.newId));

export const proposeChange = async (p, ctx) => toRegulatedText(await rg.propose(p, actorOf(ctx)));
// No approve action for Rovo or MCP (12/7 security review): approval is a button on the Jira page, pressed by a person.
export const impactCheck = async (p) => toRegulatedText(await rg.impact(p.issueKey || p.context?.jira?.issueKey));
export const auditReportAction = async (p) => toRegulatedText(await rg.report(p.id));
export const preflightAction = async (p, ctx) => toRegulatedText(await rg.preflight(p.issueKey || p.context?.jira?.issueKey, p.plannedAction, actorOf(ctx), 'agent'));

// --- UI resolver --------------------------------------------------------------
export const ui = makeResolver({
  check: ({ context }) => h.check(context.extension.issue.key),
  list: ({ payload }) => h.list(payload?.status),
  importPage: ({ payload }) => cf.importPage(payload?.page),
  record: ({ payload }) => h.record(payload),
  seed: () => h.seedSample(),
  scan: () => h.scanDrift(searchOpenIssues),
  preflight: ({ payload, context }) => rg.preflight(context.extension.issue.key, payload?.plan, context.accountId, 'panel'),
  find: ({ payload }) => h.find(payload.query, payload.includeHistory),
  supersede: ({ payload }) => h.supersede(payload.oldId, payload.newId),
  propose: ({ payload, context }) => rg.propose(payload, context.accountId),
  approve: ({ payload, context }) => rg.approve(payload.id, context.accountId, payload.comment),
  changes: ({ context }) => rg.changes(context.accountId),
  issueChanges: ({ context }) => rg.issueChanges(context.extension.issue.key, context.accountId),
  verify: () => rg.verify(),
  receipts: ({ context }) => rg.receipts(context.extension.issue.key),
  config: () => ({ tamperTest: tamperOn() }),
  testTamper: () => testTamper(),
  report: ({ payload }) => rg.report(payload.id),
});
