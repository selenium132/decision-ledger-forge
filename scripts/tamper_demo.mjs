// Tamper demo: build a trail with the app's own functions, verify it, then edit one entry in a copy and verify again.
// Run: node scripts/tamper_demo.mjs   (no network, no Forge storage; demo data is fictional)
import { propose, approve, verifyTrail } from '../src/regulated/audit.js';

let t = 0;
const now = () => `2026-12-04T09:00:${String(t++).padStart(2, '0')}Z`;
let s = { decisions: [], trail: [] };
s = propose(s, { title: 'Firmware 4.2: alarm threshold change', rationale: 'Nuisance alarms in field reports', riskClass: 'high', regulationRef: 'SOP-SW-007', proposer: 'ana' }, now()).state;
s = approve(s, 'CC-001', 'raj', now(), 'reviewed').state;
s = approve(s, 'CC-001', 'mei', now(), 'reviewed').state;

console.log('Trail for CC-001:');
for (const e of s.trail) console.log(`  #${e.seq} ${e.action.padEnd(9)} by ${e.actor.padEnd(4)} hash ${e.hash.slice(0, 12)}  prev ${e.prev.slice(0, 12)}`);
const ok = verifyTrail(s.trail);
console.log(ok.ok ? `verify: trail verified (${ok.entries} entries)` : `verify: TRAIL BROKEN at entry ${ok.brokenAt}`);

const copy = structuredClone(s.trail);
copy[1].actor = 'someone.else';
console.log('\nEdit a copy: entry #2 approver raj -> someone.else');
const bad = verifyTrail(copy);
console.log(bad.ok ? `verify: trail verified (${bad.entries} entries)` : `verify: TRAIL BROKEN at entry ${bad.brokenAt}`);
