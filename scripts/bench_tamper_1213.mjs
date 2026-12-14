// Tamper-detection bench for the Decision Ledger audit trail (verifyTrail).
// Run: node scripts/bench_tamper_1213.mjs [out.md]   (no network, no storage; all data is fictional)
// Every number in the table is computed in this run. Nothing here measures real-world use.
import { propose, approve, supersedeApproved, appendEntry, verifyTrail } from '../src/regulated/audit.js';
import { writeFileSync } from 'node:fs';

// ---- build a realistic base trail with the app's own functions ----
let t = 0;
const now = () => `2026-12-13T09:00:${String(t++ % 60).padStart(2, '0')}Z`;
let s = { decisions: [], trail: [] };
const mk = (title, risk, ref, who) => { const r = propose(s, { title, rationale: 'bench', riskClass: risk, regulationRef: ref, proposer: who }, now()); if (!r.ok) throw new Error(r.errors.join()); s = r.state; return s.decisions.at(-1).id; };
const ap = (id, who) => { const r = approve(s, id, who, now(), 'ok'); if (!r.ok) throw new Error(r.errors.join()); s = r.state; };
const a = mk('Firmware 4.2 alarm threshold change', 'high', 'SOP-SW-007', 'ana'); ap(a, 'raj'); ap(a, 'mei');
const b = mk('Housing material substitution', 'medium', 'SOP-MFG-012', 'ana'); ap(b, 'raj');
const c = mk('Cleaning step wording', 'low', 'SOP-QA-003', 'mei'); ap(c, 'raj');
const d = mk('Firmware 4.3 alarm threshold revision', 'high', 'SOP-SW-007', 'raj'); ap(d, 'ana'); ap(d, 'mei');
{ const r = supersedeApproved(s, a, d, 'raj', now()); if (!r.ok) throw new Error(r.errors.join()); s = r.state; }
const base = s.trail;
const N = base.length;

const clone = (x) => structuredClone(x);
const verdict = (tr) => verifyTrail(tr);
// rehash: recompute an entry's own hash after editing it (an attacker who knows the scheme). Uses appendEntry on the prefix.
const rebuildFrom = (tr, k, edit) => { // rewrite entry k (1-based) and recompute hashes of k..end consistently
  let out = clone(tr.slice(0, k - 1));
  for (let i = k - 1; i < tr.length; i++) {
    const e = clone(tr[i]); if (i === k - 1) edit(e);
    out = appendEntry(out, { action: e.action, decisionId: e.decisionId, actor: e.actor, at: e.at, detail: e.detail });
  }
  return out;
};
const rehashOne = (tr, k, edit) => { // rewrite entry k and recompute ONLY its own hash (later entries untouched)
  const out = clone(tr); edit(out[k - 1]);
  const pre = out.slice(0, k - 1); const e = out[k - 1];
  const re = appendEntry(pre, { action: e.action, decisionId: e.decisionId, actor: e.actor, at: e.at, detail: e.detail });
  out[k - 1] = re[k - 1]; return out;
};

// ---- scenarios: each returns [trail, expected] where expected = {ok:true} | {brokenAt:n} | {undetected:true} ----
const flip = (x) => (x.slice(0, -1) + (x.at(-1) === '0' ? '1' : '0'));
const S = [];
const add = (group, name, gen, positions) => S.push({ group, name, gen, positions });
const all = (n) => Array.from({ length: n }, (_, i) => i + 1);
add('normal', 'untouched trail', () => [clone(base), { ok: true }], [1]);
add('normal', 'object keys re-ordered in every entry', () => [base.map((e) => Object.fromEntries(Object.entries(e).reverse())), { ok: true }], [1]);
add('normal', 'trail copied through JSON round-trip', () => [JSON.parse(JSON.stringify(base)), { ok: true }], [1]);
add('boundary', 'empty trail', () => [[], { ok: true }], [1]);
add('boundary', 'single-entry trail, untouched', () => [clone(base.slice(0, 1)), { ok: true }], [1]);
add('boundary', 'single-entry trail, actor edited', () => { const x = clone(base.slice(0, 1)); x[0].actor = 'x'; return [x, { brokenAt: 1 }]; }, [1]);
add('tamper', 'actor edited', (k) => { const x = clone(base); x[k - 1].actor = 'someone.else'; return [x, { brokenAt: k }]; }, all(N));
add('tamper', 'timestamp edited', (k) => { const x = clone(base); x[k - 1].at = '2026-01-01T00:00:00Z'; return [x, { brokenAt: k }]; }, all(N));
add('tamper', 'action edited', (k) => { const x = clone(base); x[k - 1].action = x[k - 1].action === 'effective' ? 'approve' : 'effective'; return [x, { brokenAt: k }]; }, all(N));
add('tamper', 'decision id edited', (k) => { const x = clone(base); x[k - 1].decisionId = 'CC-999'; return [x, { brokenAt: k }]; }, all(N));
add('tamper', 'detail edited (extra field)', (k) => { const x = clone(base); x[k - 1].detail = { ...(x[k - 1].detail || {}), note: 'edited' }; return [x, { brokenAt: k }]; }, all(N));
add('tamper', 'hash overwritten', (k) => { const x = clone(base); x[k - 1].hash = flip(x[k - 1].hash); return [x, { brokenAt: k }]; }, all(N));
add('tamper', 'prev link overwritten', (k) => { const x = clone(base); x[k - 1].prev = flip(x[k - 1].prev); return [x, { brokenAt: k }]; }, all(N));
add('tamper', 'entry removed (not the last)', (k) => { const x = clone(base); x.splice(k - 1, 1); return [x, { brokenAt: k }]; }, all(N - 1));
add('tamper', 'two adjacent entries swapped', (k) => { const x = clone(base); [x[k - 1], x[k]] = [x[k], x[k - 1]]; return [x, { brokenAt: k }]; }, all(N - 1));
add('tamper', 'entry duplicated in place', (k) => { const x = clone(base); x.splice(k, 0, clone(x[k - 1])); return [x, { brokenAt: k + 1 }]; }, all(N));
add('tamper', 'entry edited, own hash recomputed (not the last)', (k) => [rehashOne(base, k, (e) => { e.actor = 'someone.else'; }), { brokenAt: k + 1 }], all(N - 1));
add('known-limit', 'last entry edited, own hash recomputed', () => [rehashOne(base, N, (e) => { e.actor = 'someone.else'; }), { undetected: true }], [N]);
add('known-limit', 'last entry removed (truncation)', () => [clone(base.slice(0, -1)), { undetected: true }], [N]);
add('known-limit', 'edit + whole chain recomputed from the edited entry', (k) => [rebuildFrom(base, k, (e) => { e.actor = 'someone.else'; }), { undetected: true }], all(N));

// ---- run ----
const rows = [];
let tot = { tamper: [0, 0, 0], ok: [0, 0], limit: [0, 0] };
for (const sc of S) {
  let runs = 0, correct = 0, detected = 0, located = 0, fp = 0, ms = [];
  for (const k of sc.positions) {
    const [tr, exp] = sc.gen(k);
    const t0 = performance.now(); const r = verdict(tr); ms.push(performance.now() - t0);
    runs++;
    if (exp.ok) { if (r.ok) correct++; else fp++; }
    else if (exp.undetected) { if (r.ok) correct++; }           // correct = behaves as the documented limit
    else { if (!r.ok) { detected++; if (r.brokenAt === exp.brokenAt) located++; } }
  }
  rows.push({ ...sc, runs, correct, detected, located, fp, medMs: ms.sort((x, y) => x - y)[Math.floor(ms.length / 2)] });
}

// ---- timing at scale ----
const sizes = [10, 100, 1000, 10000];
const timing = sizes.map((n) => {
  let tr = [];
  for (let i = 0; i < n; i++) tr = appendEntry(tr, { action: 'approve', decisionId: `CC-${String(i % 50 + 1).padStart(3, '0')}`, actor: `user${i % 7}`, at: `2026-12-13T09:00:00Z`, detail: { comment: 'ok', have: 1, need: 2 } });
  const reps = n >= 10000 ? 5 : 30; const clean = [], dirty = [];
  verifyTrail(tr);
  for (let r = 0; r < reps; r++) { const t0 = performance.now(); verifyTrail(tr); clean.push(performance.now() - t0); }
  const bad = clone(tr); bad[n - 1].actor = 'x';           // worst case: break at the last entry
  const early = clone(tr); early[0].actor = 'x';            // best case: break at the first entry
  const e2 = []; for (let r = 0; r < reps; r++) { const t0 = performance.now(); verifyTrail(early); e2.push(performance.now() - t0); }
  for (let r = 0; r < reps; r++) { const t0 = performance.now(); verifyTrail(bad); dirty.push(performance.now() - t0); }
  const med = (x) => x.sort((p, q) => p - q)[Math.floor(x.length / 2)];
  const rb = verifyTrail(bad), re = verifyTrail(early);
  return { n, reps, clean: med(clean), last: med(dirty), first: med(e2), lastOk: rb.brokenAt === n, firstOk: re.brokenAt === 1 };
});

// ---- markdown ----
const f = (x) => x < 0.01 ? x.toFixed(4) : x < 1 ? x.toFixed(3) : x.toFixed(2);
const T = rows.filter((r) => r.group === 'tamper');
const sum = (arr, k) => arr.reduce((p, r) => p + r[k], 0);
const L = [];
L.push('# Decision Ledger: tamper-detection bench (2026-12-13)');
L.push('');
L.push(`Script: \`bench_tamper_1213.mjs\` (calls the app's own \`propose\`, \`approve\`, \`supersedeApproved\`, \`appendEntry\`, \`verifyTrail\` from \`src/regulated/audit.js\`). Node ${process.version}, one machine, no network. Base trail: ${N} entries from 4 fictional changes (one superseded). Data is fictional; nothing here measures real-world use.`);
L.push('');
L.push('## Detection and localisation');
L.push('');
L.push('"Located" means `verifyTrail` reported `brokenAt` equal to the first entry whose content or link no longer matches the chain. Each tamper scenario is run at every valid position of the base trail.');
L.push('');
L.push('| Group | Scenario | Runs | Detected | Located correctly | Median verify (ms; first row includes JIT warm-up) |');
L.push('|---|---|---:|---:|---:|---:|');
for (const r of rows) {
  if (r.group === 'tamper') L.push(`| tamper | ${r.name} | ${r.runs} | ${r.detected}/${r.runs} | ${r.located}/${r.runs} | ${f(r.medMs)} |`);
  else if (r.group === 'known-limit') L.push(`| known limit | ${r.name} | ${r.runs} | ${r.runs - r.correct}/${r.runs} | n/a | ${f(r.medMs)} |`);
  else L.push(`| ${r.group} | ${r.name} | ${r.runs} | accepted ${r.correct}/${r.runs} (false alarms ${r.fp}) | n/a | ${f(r.medMs)} |`);
}
L.push('');
const tr = sum(T, 'runs'), td = sum(T, 'detected'), tl = sum(T, 'located');
const fpAll = sum(rows.filter((r) => r.group !== 'tamper' && r.group !== 'known-limit'), 'fp');
L.push(`**Tamper scenarios total:** detected ${td}/${tr} (${(100 * td / tr).toFixed(1)}%), located correctly ${tl}/${td} of detected (${(100 * tl / td).toFixed(1)}%). False alarms on untouched or boundary-ok trails: ${fpAll}.`);
L.push('');
L.push('## Known limits (stated, not hidden)');
L.push('');
L.push('The hash chain alone cannot see an attacker who rewrites the **last** entry with a valid hash, drops the **last** entry, or recomputes the whole chain from the edited entry onward. The "known limit" rows above show those cases are accepted as valid by `verifyTrail`. Catching them needs a copy of the latest hash kept outside the store (for example, written to a separate system at each approval). This bench does not test such an anchor.');
L.push('');
L.push('## Verify time by trail length');
L.push('');
L.push('Median of repeated runs, in-process, single-threaded. "Break at last entry" is the slowest case for a failing trail (the whole chain is walked); "break at first entry" is the fastest.');
L.push('');
L.push('| Entries | Runs per cell | Clean trail (ms) | Break at last entry (ms) | Break at first entry (ms) | brokenAt reported correctly |');
L.push('|---:|---:|---:|---:|---:|---|');
for (const x of timing) L.push(`| ${x.n} | ${x.reps} | ${f(x.clean)} | ${f(x.last)} | ${f(x.first)} | ${x.lastOk && x.firstOk ? 'yes' : 'NO'} |`);
L.push('');
L.push('## Not measured');
L.push('');
L.push('Time saved for real reviewers, number of installs or real audits, timing inside Forge (storage and network add to the in-process figures), and any tamper that does not go through the trail array.');
const md = L.join('\n') + '\n';
const out = process.argv[2];
if (out) writeFileSync(out, md); else process.stdout.write(md);
