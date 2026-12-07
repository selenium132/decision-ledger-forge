// Read-change-write with a revision check (12/7 security review: two calls at the same time used to
// overwrite each other, dropping a decision or an audit entry). `fn` gets a fresh copy on every attempt and
// returns { ok, next, ...result } or a refusal { ok: false, errors }; it must not have side effects.
export const CONFLICT = 'another change was saved at the same time; nothing was changed, try again';

export async function mutateVersioned(load, saveIfUnchanged, fn, tries = 5) {
  for (let i = 0; i < tries; i++) {
    const { rev, data } = await load();
    const r = await fn(data);
    if (!r.ok || r.next === undefined) return r; // refused, or nothing to write
    if (await saveIfUnchanged(rev, r.next)) return r;
  }
  return { ok: false, errors: [CONFLICT] };
}
