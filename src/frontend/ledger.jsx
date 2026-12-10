import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { safeSourceUrl } from '../core/safe.js';

// Only https links on an Atlassian Cloud site become links (12/7 security review); anything else is shown as text.
function SourceLink({ url }) {
  if (!url) return null;
  const href = safeSourceUrl(url);
  return href ? <Link href={href} openNewTab>Source</Link> : <Text size="small">Source (not linked): {String(url).slice(0, 200)}</Text>;
}

const FILTERS = [['all', 'All'], ['active', 'Active'], ['superseded', 'Superseded'], ['revoked', 'Revoked']];
const APPEARANCE = { active: 'success', superseded: 'moved', revoked: 'removed' };

function Row({ d }) {
  return (
    <Box padding="space.100">
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={APPEARANCE[d.status] || 'default'}>{d.status}</Lozenge>
          <Text weight="bold">{d.title}</Text>
        </Inline>
        <Text>Why: {d.rationale}</Text>
        <Text size="small">decided {d.decidedAt}{d.owner ? ` by ${d.owner}` : ''}{d.supersededBy ? ` · replaced by ${d.supersededBy}` : ''} · {d.id}</Text>
        <SourceLink url={d.sourceUrl} />
      </Stack>
    </Box>
  );
}


const CHANGE_APPEARANCE = { proposed: 'inprogress', active: 'success', superseded: 'moved' };
const LABEL = { proposed: 'pending approval', active: 'in force', superseded: 'replaced' };

// One change. Approve is hidden once this viewer has approved. The proposer still sees it, and the server refuses it;
// the server checks every approve, with the approver taken from the Forge context, never from the page.
function ChangeRow({ c, onDone }) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = async () => {
    setBusy(true);
    try {
      const r = await invoke('approve', { id: c.id, comment });
      setMsg(r.ok ? { ok: true, text: `Approved. ${r.decision.id} is ${LABEL[r.decision.status] || r.decision.status} (${r.decision.approvals.length} of ${c.need}).${r.replaced ? ` ${r.replaced} is now marked replaced by ${r.decision.id}.` : ''}` } : { ok: false, text: r.errors.join('; ') });
      if (r.ok) onDone();
    } catch (e) {
      setMsg({ ok: false, text: String(e.message || e) });
    }
    setBusy(false);
  };
  return (
    <Box padding="space.100">
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={CHANGE_APPEARANCE[c.status] || 'default'}>{c.statusLabel || LABEL[c.status] || c.status}</Lozenge>
          <Text weight="bold">{c.title}</Text>
        </Inline>
        <Text size="small">{c.riskClass} risk · {c.regulationRef} · approvals {c.have} of {c.need} · proposed by {c.mine ? 'you' : c.proposedBy}{c.approvedBy && c.approvedBy.length ? ` · approved by ${c.approvedBy.join(', ')}` : ''} · {c.id}</Text>
        {c.replaces ? <Text size="small">Replaces {c.replaces}{c.replacesTitle ? `: ${c.replacesTitle}` : ''}</Text> : null}
        {c.status === 'proposed' && !c.approvedByYou ? (
          <Inline space="space.100" alignBlock="center">
            <Textfield name={`comment-${c.id}`} placeholder="Comment (optional)" onChange={(e) => setComment(e.target.value)} />
            <Button appearance="primary" isDisabled={busy} onClick={run}>{busy ? 'Approving' : 'Approve'}</Button>
          </Inline>
        ) : null}
        {msg ? <SectionMessage appearance={msg.ok ? 'success' : 'error'}><Text>{msg.text}</Text></SectionMessage> : null}
      </Stack>
    </Box>
  );
}

// Recompute the hash chain of the audit trail and say whether any stored entry was edited.
function VerifyTrail() {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const [tamper, setTamper] = useState(false);
  useEffect(() => { invoke('config').then((c) => setTamper(!!(c && c.tamperTest))).catch(() => {}); }, []);
  const run = async () => {
    setBusy(true);
    try { setRes(await invoke('verify')); } catch (e) { setRes({ ok: false, errors: [String(e.message || e)] }); }
    setBusy(false);
  };
  const edit = async () => { await invoke('testTamper'); setRes(null); };
  const t = res && res.ok ? res.trail : null;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center">
        <Button isDisabled={busy} onClick={run}>{busy ? 'Verifying' : 'Verify audit trail'}</Button>
        {tamper ? <Button appearance="warning" onClick={edit}>Test only: edit stored entry 2</Button> : null}
      </Inline>
      {t ? (t.ok
        ? <SectionMessage appearance="success"><Text>Audit trail verified: {t.entries} entries, every hash matches.</Text></SectionMessage>
        : <SectionMessage appearance="error"><Text>Audit trail broken at entry {t.brokenAt}{t.entry ? ` (${t.entry.action} on ${t.entry.decisionId})` : ''}: that stored entry no longer matches its hash.</Text></SectionMessage>) : null}
      {res && !res.ok ? <SectionMessage appearance="error"><Text>{res.errors.join('; ')}</Text></SectionMessage> : null}
    </Stack>
  );
}

function ChangeControl() {
  const [state, setState] = useState({ loading: true });
  const load = async () => {
    try { setState({ loading: false, res: await invoke('changes') }); }
    catch (e) { setState({ loading: false, res: { ok: false, errors: [String(e.message || e)] } }); }
  };
  useEffect(() => { load(); }, []);
  const res = state.res;
  return (
    <Stack space="space.100">
      <Heading size="medium">Change control</Heading>
      <Text size="small">Regulated changes need approval by people other than the proposer (high risk: two). Approval is done here by a person; the Rovo agent cannot approve.</Text>
      {state.loading ? <Spinner label="Loading changes" /> : null}
      {res && !res.ok ? <SectionMessage appearance="error"><Text>{res.errors.join('; ')}</Text></SectionMessage> : null}
      {res && res.ok && !res.changes.length ? <SectionMessage appearance="information"><Text>No proposed changes yet.</Text></SectionMessage> : null}
      {res && res.ok ? res.changes.map((c) => <ChangeRow key={c.id} c={c} onDone={load} />) : null}
      <VerifyTrail />
    </Stack>
  );
}

function ImportBox({ onDone }) {
  const [page, setPage] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = async () => {
    setBusy(true);
    try {
      const r = await invoke('importPage', { page });
      setMsg(r);
      if (r.ok) onDone();
    } catch (e) {
      setMsg({ ok: false, errors: [String(e.message || e)] });
    }
    setBusy(false);
  };
  return (
    <Stack space="space.100">
      <Heading size="small">Import decisions from a Confluence page</Heading>
      <Text size="small">Paste the page URL or its id. Items marked Decided in the page's decision lists are added with a link back to the page. Undecided items are left out.</Text>
      <Textfield name="page" placeholder="Confluence page URL or id" onChange={(e) => setPage(e.target.value)} />
      <Inline><Button appearance="primary" isDisabled={busy || !page} onClick={run}>{busy ? 'Importing' : 'Import decisions'}</Button></Inline>
      {msg ? (
        <SectionMessage appearance={msg.ok ? 'success' : 'error'}>
          <Text>{msg.ok
            ? `${msg.imported.length} imported from "${msg.page.title}"${msg.skippedExisting ? `, ${msg.skippedExisting} already in the ledger` : ''}${msg.skippedUndecided ? `, ${msg.skippedUndecided} undecided left out` : ''}.`
            : msg.errors.join('; ')}</Text>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

function ScanBox() {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const run = async () => {
    setBusy(true);
    try { setRes(await invoke('scan')); }
    catch (e) { setRes({ ok: false, errors: [String(e.message || e)] }); }
    setBusy(false);
  };
  return (
    <Stack space="space.100">
      <Heading size="small">Scan open issues for drift</Heading>
      <Text size="small">Checks the 50 most recently updated open issues you can read and lists the ones that still follow a decision that was replaced. Nothing is changed.</Text>
      <Inline><Button isDisabled={busy} onClick={run}>{busy ? 'Scanning' : 'Scan open issues'}</Button></Inline>
      {res && !res.ok ? <SectionMessage appearance="error"><Text>{res.errors.join('; ')}</Text></SectionMessage> : null}
      {res && res.ok && res.noReplaced ? <SectionMessage appearance="information"><Text>Scanned {res.scanned} open issues. No decision has been replaced yet, so there is no drift to find.</Text></SectionMessage> : null}
      {res && res.ok && !res.noReplaced && !res.flagged.length ? <SectionMessage appearance="success"><Text>Scanned {res.scanned} open issues. None follows a replaced decision.</Text></SectionMessage> : null}
      {res && res.ok && res.flagged.length ? (
        <SectionMessage appearance="warning" title={`${res.flagged.length} of ${res.scanned} open issues follow a replaced decision`}>
          <Stack space="space.050">
            {res.flagged.map((f) => (
              <Text key={f.key}>{f.key}: {f.summary} (replaced: {f.drift.map((x) => `${x.title}${x.replacedBy ? `, now ${x.replacedBy.title}` : ''}`).join('; ')})</Text>
            ))}
          </Stack>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

function SeedBox({ onDone }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = async () => {
    setBusy(true);
    try { const r = await invoke('seed'); setMsg(r); if (r.ok) onDone(); }
    catch (e) { setMsg({ ok: false, errors: [String(e.message || e)] }); }
    setBusy(false);
  };
  return (
    <Stack space="space.100">
      <Heading size="small">Try it with sample data</Heading>
      <Text size="small">Adds two sample decisions about a sterilization cycle hold, one replaced by the other. Then open an issue whose summary says to plan the standard hold for the sterilization cycle: the panel flags it as following a replaced decision. No Rovo needed.</Text>
      <Inline><Button isDisabled={busy} onClick={run}>{busy ? 'Adding' : 'Add sample decisions'}</Button></Inline>
      {msg ? <SectionMessage appearance={msg.ok ? 'success' : 'error'}><Text>{msg.ok ? (msg.added ? 'Added 2 sample decisions.' : 'Sample decisions are already there.') : msg.errors.join('; ')}</Text></SectionMessage> : null}
    </Stack>
  );
}

function LedgerPage() {
  const [status, setStatus] = useState('all');
  const [state, setState] = useState({ loading: true });
  const load = async (s) => {
    setState((p) => ({ ...p, loading: true }));
    try { setState({ loading: false, res: await invoke('list', { status: s }) }); }
    catch (e) { setState({ loading: false, res: { ok: false, errors: [String(e.message || e)] } }); }
  };
  useEffect(() => { load(status); }, [status]);

  const res = state.res;
  return (
    <Stack space="space.300">
      <Heading size="large">All recorded decisions</Heading>
      <Inline space="space.100" alignBlock="center">
        {FILTERS.map(([key, label]) => (
          <Button key={key} appearance={status === key ? 'primary' : 'default'} onClick={() => setStatus(key)}>
            {label}{res && res.ok ? ` (${res.counts[key]})` : ''}
          </Button>
        ))}
      </Inline>
      {state.loading && !res ? <Spinner label="Loading decisions" /> : null}
      {res && !res.ok ? <SectionMessage appearance="error"><Text>{res.errors.join('; ')}</Text></SectionMessage> : null}
      <Text size="small">Some decisions may be hidden by Confluence page permissions.</Text>
      {res && res.ok && !res.decisions.length ? <SectionMessage appearance="information"><Text>No decisions with this status.</Text></SectionMessage> : null}
      {res && res.ok ? res.decisions.map((d) => <Row key={d.id} d={d} />) : null}
      <ChangeControl />
      <ImportBox onDone={() => load(status)} />
      <ScanBox />
      <SeedBox onDone={() => load(status)} />
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><LedgerPage /></React.StrictMode>);
