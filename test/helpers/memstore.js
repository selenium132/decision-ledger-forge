// In-memory stand-in for src/store.js. Offers both the plain (load/save) and the versioned
// (load with a revision / save only if the revision did not move) interface, plus a hook that runs
// once right after a read: the hook can make another write, which reproduces two calls racing.
export function memStore({ ledger = [], state = { decisions: [], trail: [] } } = {}) {
  const box = { ledger: { rev: 0, data: structuredClone(ledger) }, state: { rev: 0, data: structuredClone(state) } };
  let afterRead = null;
  const read = async (k) => {
    const snap = { rev: box[k].rev, data: structuredClone(box[k].data) };
    if (afterRead) { const f = afterRead; afterRead = null; await f(); }
    return snap;
  };
  const write = (k, data) => { box[k] = { rev: box[k].rev + 1, data: structuredClone(data) }; };
  const writeIf = (k, rev, data) => { if (box[k].rev !== rev) return false; write(k, data); return true; };
  return {
    loadAll: async () => (await read('ledger')).data,
    saveAll: async (d) => write('ledger', d),
    loadAllVersioned: () => read('ledger'),
    saveAllIfUnchanged: async (rev, d) => writeIf('ledger', rev, d),
    loadState: async () => (await read('state')).data,
    saveState: async (s) => write('state', s),
    loadStateVersioned: () => read('state'),
    saveStateIfUnchanged: async (rev, s) => writeIf('state', rev, s),
    raw: () => box.ledger.data,
    rawState: () => box.state.data,
    tamper: (f) => { box.state.data = f(structuredClone(box.state.data)); },
    onNextRead: (f) => { afterRead = f; },
  };
}
