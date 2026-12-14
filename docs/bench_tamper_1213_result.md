# Decision Ledger: tamper-detection bench (2026-12-13)

Script: `scripts/bench_tamper_1213.mjs` (calls the app's own `propose`, `approve`, `supersedeApproved`, `appendEntry`, `verifyTrail` from `src/regulated/audit.js`). Node v23.11.0, one machine, no network. Base trail: 15 entries from 4 fictional changes (one superseded). Data is fictional; nothing here measures real-world use.

## Detection and localisation

"Located" means `verifyTrail` reported `brokenAt` equal to the first entry whose content or link no longer matches the chain. Each tamper scenario is run at every valid position of the base trail.

| Group | Scenario | Runs | Detected | Located correctly | Median verify (ms; first row includes JIT warm-up) |
|---|---|---:|---:|---:|---:|
| normal | untouched trail | 1 | accepted 1/1 (false alarms 0) | n/a | 1.59 |
| normal | object keys re-ordered in every entry | 1 | accepted 1/1 (false alarms 0) | n/a | 0.101 |
| normal | trail copied through JSON round-trip | 1 | accepted 1/1 (false alarms 0) | n/a | 0.133 |
| boundary | empty trail | 1 | accepted 1/1 (false alarms 0) | n/a | 0.0031 |
| boundary | single-entry trail, untouched | 1 | accepted 1/1 (false alarms 0) | n/a | 0.015 |
| boundary | single-entry trail, actor edited | 1 | accepted 0/1 (false alarms 0) | n/a | 0.021 |
| tamper | actor edited | 15 | 15/15 | 15/15 | 0.042 |
| tamper | timestamp edited | 15 | 15/15 | 15/15 | 0.062 |
| tamper | action edited | 15 | 15/15 | 15/15 | 0.097 |
| tamper | decision id edited | 15 | 15/15 | 15/15 | 0.087 |
| tamper | detail edited (extra field) | 15 | 15/15 | 15/15 | 0.063 |
| tamper | hash overwritten | 15 | 15/15 | 15/15 | 0.053 |
| tamper | prev link overwritten | 15 | 15/15 | 15/15 | 0.073 |
| tamper | entry removed (not the last) | 14 | 14/14 | 14/14 | 0.093 |
| tamper | two adjacent entries swapped | 14 | 14/14 | 14/14 | 0.077 |
| tamper | entry duplicated in place | 15 | 15/15 | 15/15 | 0.095 |
| tamper | entry edited, own hash recomputed (not the last) | 14 | 14/14 | 14/14 | 0.058 |
| known limit | last entry edited, own hash recomputed | 1 | 0/1 | n/a | 0.060 |
| known limit | last entry removed (truncation) | 1 | 0/1 | n/a | 0.058 |
| known limit | edit + whole chain recomputed from the edited entry | 15 | 0/15 | n/a | 0.125 |

**Tamper scenarios total:** detected 162/162 (100.0%), located correctly 162/162 of detected (100.0%). False alarms on untouched or boundary-ok trails: 0.

## Known limits (stated, not hidden)

The hash chain alone cannot see an attacker who rewrites the **last** entry with a valid hash, drops the **last** entry, or recomputes the whole chain from the edited entry onward. The "known limit" rows above show those cases are accepted as valid by `verifyTrail`. Catching them needs a copy of the latest hash kept outside the store (for example, written to a separate system at each approval). This bench does not test such an anchor.

## Verify time by trail length

Median of repeated runs, in-process, single-threaded. "Break at last entry" is the slowest case for a failing trail (the whole chain is walked); "break at first entry" is the fastest.

| Entries | Runs per cell | Clean trail (ms) | Break at last entry (ms) | Break at first entry (ms) | brokenAt reported correctly |
|---:|---:|---:|---:|---:|---|
| 10 | 30 | 0.088 | 0.112 | 0.0098 | yes |
| 100 | 30 | 1.02 | 0.803 | 0.0043 | yes |
| 1000 | 30 | 9.26 | 8.05 | 0.0030 | yes |
| 10000 | 5 | 54.88 | 76.05 | 0.0043 | yes |

## Not measured

Time saved for real reviewers, number of installs or real audits, timing inside Forge (storage and network add to the in-process figures), and any tamper that does not go through the trail array.
