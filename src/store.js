// Forge KVS adapter. One key per site holds the ledger (MVP: KVS values cap at 240 KiB,
// roughly 600 decisions; move to custom entities with an index before that).
//
// Writes are compare-and-set (12/7 security review). Each value is saved as { __rev, data } and, in the same
// transaction, a "revision" entity with the same number is written on the condition that it still holds the
// number that was read. If another call saved in between, the condition fails, nothing is written and the
// caller reads again. Values saved before 12/7 (no __rev) read as revision 0.
import { kvs, Filter, FilterConditions } from '@forge/kvs';

const KEY = 'decision-ledger:v3'; // v2 (12/7): demo ledger reset before the final recording; v1 is left unread
const STATE_KEY = 'change-control:v5'; // v2 (12/7): hashes no longer depend on key order. v3 (12/7): changes can replace a decision; v2 demo data dropped
const REV = 'revision';
const revKey = (key) => `rev:${key}`;

async function loadVersioned(key, empty) {
  const v = await kvs.get(key);
  if (v && typeof v === 'object' && !Array.isArray(v) && Number.isInteger(v.__rev) && 'data' in v) return { rev: v.__rev, data: v.data ?? empty() };
  return { rev: 0, data: v ?? empty() };
}

async function ensureRevision(key) {
  // First write for this key: create the revision entity at 0. FAIL_IF_EXISTS keeps an existing one untouched.
  try { await kvs.entity(REV).set(revKey(key), { rev: 0 }, { keyPolicy: 'FAIL_IF_EXISTS' }); } catch { /* exists */ }
}

async function saveIfUnchanged(key, expectedRev, data, empty) {
  if (expectedRev === 0) await ensureRevision(key);
  try {
    await kvs.transact()
      .set(key, { __rev: expectedRev + 1, data })
      .set(revKey(key), { rev: expectedRev + 1 }, { entityName: REV, conditions: new Filter().and('rev', FilterConditions.equalTo(expectedRev)) })
      .execute();
    return true;
  } catch (e) {
    // A failed condition means someone else saved: report a conflict so the caller retries.
    // Any other failure (size limit, outage) is thrown, so it is not mistaken for a conflict.
    const now = await loadVersioned(key, empty);
    if (now.rev !== expectedRev) return false;
    const ent = await kvs.entity(REV).get(revKey(key)).catch(() => null);
    if (ent && ent.rev !== expectedRev) return false;
    throw e;
  }
}

const emptyLedger = () => [];
const emptyState = () => ({ decisions: [], trail: [] });

export async function loadAll() { return (await loadVersioned(KEY, emptyLedger)).data; }
export const loadAllVersioned = () => loadVersioned(KEY, emptyLedger);
export const saveAllIfUnchanged = (rev, decisions) => saveIfUnchanged(KEY, rev, decisions, emptyLedger);

// Regulated change control: decisions and the hash-chained trail are saved together in one write.
export async function loadState() { return (await loadVersioned(STATE_KEY, emptyState)).data; }
export const loadStateVersioned = () => loadVersioned(STATE_KEY, emptyState);
export const saveStateIfUnchanged = (rev, state) => saveIfUnchanged(STATE_KEY, rev, state, emptyState);
