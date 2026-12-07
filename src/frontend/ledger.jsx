import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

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
        <Text size="small">{d.id} · decided {d.decidedAt}{d.owner ? ` by ${d.owner}` : ''}{d.supersededBy ? ` · replaced by ${d.supersededBy}` : ''}</Text>
        {d.sourceUrl ? <Link href={d.sourceUrl} openNewTab>Source</Link> : null}
      </Stack>
    </Box>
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
      {res && res.ok && !res.decisions.length ? <SectionMessage appearance="information"><Text>No decisions with this status.</Text></SectionMessage> : null}
      {res && res.ok ? res.decisions.map((d) => <Row key={d.id} d={d} />) : null}
      <ImportBox onDone={() => load(status)} />
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><LedgerPage /></React.StrictMode>);
