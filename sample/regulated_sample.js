// Fictional sample data for a medical-device maker. No real company, product or regulation text.
import { propose, approve } from '../src/regulated/audit.js';
export function buildSample() {
  let s = { decisions: [], trail: [] };
  const step = (r) => { if (!r.ok) throw new Error(r.errors.join()); s = r.state; };
  step(propose(s, { title: 'Sterilization cycle for pump housing is fixed at 134C for 18 min', rationale: 'Validation run VR-22 showed lower cycles left bioburden above limit', scope: ['sterilization', 'housing', 'cycle'], riskClass: 'high', regulationRef: 'ISO 13485 7.5.2 (process validation)', proposer: 'ana.quality' }, '2026-10-01T09:00:00Z'));
  step(approve(s, 'CC-001', 'raj.regulatory', '2026-10-02T10:00:00Z', 'VR-22 reviewed'));
  step(approve(s, 'CC-001', 'mei.engineering', '2026-10-03T11:00:00Z'));
  step(propose(s, { title: 'Supplier lot records must be retained 10 years', rationale: 'Matches device lifetime plus two years', scope: ['supplier', 'lot', 'retention'], riskClass: 'medium', regulationRef: 'SOP-QA-014', proposer: 'ana.quality' }, '2026-10-10T09:00:00Z'));
  step(approve(s, 'CC-002', 'raj.regulatory', '2026-10-11T10:00:00Z'));
  step(propose(s, { title: 'Firmware release needs a second reviewer for alarm logic changes', rationale: 'Post-market complaint 2026-031 traced to unreviewed alarm threshold edit', scope: ['firmware', 'alarm', 'release'], riskClass: 'high', regulationRef: 'IEC 62304 change process (team SOP-SW-007)', proposer: 'tom.software' }, '2026-11-02T09:00:00Z'));
  step(approve(s, 'CC-003', 'mei.engineering', '2026-11-03T10:00:00Z'));
  return s;
}
