// Forge KVS adapter. One key per site holds the ledger (MVP: KVS values cap at 240 KiB,
// roughly 600 decisions; move to custom entities with an index before that).
import { kvs } from '@forge/kvs';

const KEY = 'decision-ledger:v1';

export async function loadAll() {
  return (await kvs.get(KEY)) || [];
}

export async function saveAll(decisions) {
  await kvs.set(KEY, decisions);
}

// Regulated change control: decisions and the hash-chained trail are saved together in one write.
const STATE_KEY = 'change-control:v2'; // v2 (12/7): hashes no longer depend on key order; v1 trails cannot be verified
export async function loadState() {
  return (await kvs.get(STATE_KEY)) || { decisions: [], trail: [] };
}
export async function saveState(state) {
  await kvs.set(STATE_KEY, state);
}
