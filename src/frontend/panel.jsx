import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Form, FormSection, FormFooter, Heading, Inline, Label, Link, Lozenge,
  SectionMessage, Spinner, Stack, Text, Textfield, TextArea, useForm,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { safeSourceUrl } from '../core/safe.js';

// Only https links on an Atlassian Cloud site become links (12/7 security review); anything else is shown as text.
function SourceLink({ url }) {
  if (!url) return null;
  const href = safeSourceUrl(url);
  return href ? <Link href={href} openNewTab>Source</Link> : <Text size="small">Source (not linked): {String(url).slice(0, 200)}</Text>;
}

function DecisionRow({ hit }) {
  const d = hit.decision;
  return (
    <Box padding="space.100">
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={d.status === 'active' ? 'success' : 'removed'}>{d.status}</Lozenge>
          <Text weight="bold">{d.title}</Text>
        </Inline>
        <Text>Why: {d.rationale}</Text>
        <Text size="small">
          decided {d.decidedAt}{d.owner ? ` by ${d.owner}` : ''} · {d.id}
          {hit.matched?.length ? ` · matched on ${hit.matched.join(', ')}` : ''}
        </Text>
        <SourceLink url={d.sourceUrl} />
      </Stack>
    </Box>
  );
}

// Drift: the issue still matches a decision that was replaced, so it may be planned against the old rule.
function Drift({ drift }) {
  if (!drift || !drift.length) return null;
  return (
    <SectionMessage appearance="warning" title="This issue follows a replaced decision">
      <Stack space="space.050">
        {drift.map((x) => (
          <Text key={x.decision.id}>"{x.decision.title}" was replaced{x.replacedBy ? ` by ${x.replacedBy.title} (${x.replacedBy.id})` : ''}. Check this issue against the current rule.</Text>
        ))}
      </Stack>
    </SectionMessage>
  );
}

// Agent preflight receipts: each check an agent ran before acting on this issue, as written to the hash chain.
function Receipts({ rc }) {
  if (!rc || !rc.ok || !rc.receipts.length) return null;
  return (
    <Stack space="space.050">
      <Heading size="small">Agent preflight checks</Heading>
      {rc.receipts.map((x) => (
        <Inline key={x.seq} space="space.100" alignBlock="center">
          <Lozenge appearance={x.verdict === 'clear' ? 'success' : 'moved'}>{x.verdict}</Lozenge>
          <Text size="small">{x.at.slice(0, 16).replace('T', ' ')} UTC · asked by {x.by} via the Rovo agent · receipt #{x.seq} ({x.hash})</Text>
        </Inline>
      ))}
    </Stack>
  );
}

// Regulated changes that touch this issue: in force only after enough people other than the proposer approve.
function ChangeControl({ cc }) {
  if (!cc || !cc.ok || (!cc.effective.length && !cc.pending.length)) return null;
  const row = (c, inForce) => (
    <Box key={c.id} padding="space.100">
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={inForce ? 'success' : 'moved'}>{inForce ? 'in force' : 'pending approval'}</Lozenge>
          <Text weight="bold">{c.title}</Text>
        </Inline>
        <Text size="small">{c.riskClass} risk · {c.regulationRef} · approvals {c.have} of {c.need} · {c.id}{c.approvedBy && c.approvedBy.length ? ` · approved by ${c.approvedBy.join(', ')}` : ''}</Text>
        {c.replaces ? <Text size="small">{inForce ? 'Replaced' : 'Will replace'} {c.replaces}{c.replacesTitle ? `: ${c.replacesTitle}` : ''}</Text> : null}
      </Stack>
    </Box>
  );
  return (
    <Stack space="space.100">
      <Heading size="small">Change control</Heading>
      {cc.effective.map((c) => row(c, true))}
      {cc.pending.map((c) => row(c, false))}
    </Stack>
  );
}

function RecordForm({ onDone }) {
  const { handleSubmit, register, getFieldId } = useForm();
  const [errors, setErrors] = useState(null);
  const submit = async (v) => {
    const r = await invoke('record', v);
    if (!r.ok) return setErrors(r.errors);
    setErrors(null);
    onDone(r.warnings || []);
  };
  return (
    <Form onSubmit={handleSubmit(submit)}>
      <FormSection>
        {errors ? <SectionMessage appearance="error"><Text>{errors.join('; ')}</Text></SectionMessage> : null}
        <Label labelFor={getFieldId('title')}>Decision</Label>
        <Textfield {...register('title', { required: true })} />
        <Label labelFor={getFieldId('rationale')}>Why (required)</Label>
        <TextArea {...register('rationale', { required: true })} />
        <Label labelFor={getFieldId('scope')}>Applies to (comma-separated terms)</Label>
        <Textfield {...register('scope')} />
        <Label labelFor={getFieldId('owner')}>Decided by</Label>
        <Textfield {...register('owner')} />
        <Label labelFor={getFieldId('sourceUrl')}>Source link (meeting notes, page, issue)</Label>
        <Textfield {...register('sourceUrl')} />
      </FormSection>
      <FormFooter><Button appearance="primary" type="submit">Record decision</Button></FormFooter>
    </Form>
  );
}

function Panel() {
  const [state, setState] = useState({ loading: true });
  const [adding, setAdding] = useState(false);
  const [warnings, setWarnings] = useState([]);
  const load = async () => {
    setState({ loading: true });
    try {
      const [res, cc, rc] = await Promise.all([invoke('check'), invoke('issueChanges').catch(() => null), invoke('receipts').catch(() => null)]);
      setState({ loading: false, res, cc, rc });
    }
    catch (e) { setState({ loading: false, res: { ok: false, errors: [String(e.message || e)] } }); }
  };
  useEffect(() => { load(); }, []);

  if (state.loading) return <Spinner label="Checking recorded decisions" />;
  const { res } = state;
  return (
    <Stack space="space.200">
      {warnings.length ? <SectionMessage appearance="warning"><Text>Recorded. {warnings.join(' ')}</Text></SectionMessage> : null}
      {!res.ok ? (
        <SectionMessage appearance="error"><Text>{res.errors.join('; ')}</Text></SectionMessage>
      ) : res.hits.length ? (
        <>
          <Heading size="small">{res.hits.length === 1 ? '1 recorded decision applies' : `${res.hits.length} recorded decisions apply`} to this issue</Heading>
          {res.hits.map((h) => <DecisionRow key={h.decision.id} hit={h} />)}
        </>
      ) : (
        <SectionMessage appearance="information"><Text>No recorded decision applies to this issue.</Text></SectionMessage>
      )}
      <Drift drift={res.ok ? res.drift : null} />
      <ChangeControl cc={state.cc} />
      <Receipts rc={state.rc} />
      {adding
        ? <RecordForm onDone={(w) => { setWarnings(w); setAdding(false); load(); }} />
        : <Button onClick={() => setAdding(true)}>Record a decision</Button>}
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><Panel /></React.StrictMode>);
