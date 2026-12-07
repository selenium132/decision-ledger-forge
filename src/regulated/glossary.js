// Vocabulary for regulated change control (medical device, manufacturing, finance).
// Sample labels only: the app stores whatever reference the team types; it does not interpret regulations.
export const RISK_CLASSES = ['low', 'medium', 'high'];
export const DOMAINS = {
  device: { label: 'Medical device change control', refExamples: ['ISO 13485 7.3.9', 'FDA 21 CFR 820'] },
  manufacturing: { label: 'Manufacturing process change', refExamples: ['IATF 16949 8.5.6'] },
  finance: { label: 'Financial control change', refExamples: ['internal policy FIN-', 'SOX control'] },
};
// Approvals needed before a change decision becomes effective, by risk class.
export const REQUIRED_APPROVALS = { low: 1, medium: 1, high: 2 };
