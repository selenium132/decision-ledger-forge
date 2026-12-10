# Decision Ledger for Jira

A Forge app that keeps a team's recorded decisions and approved changes next to the Jira work they govern. Built for Codegeist 2026 (category: Apps for Specialized Industries).

A process change in a regulated team, such as a medical device maker, needs a recorded reason, a reference to the rule behind it, and sign-off from someone other than the author. That record usually sits in a spreadsheet or Confluence page nobody opens while working a Jira issue. Decision Ledger shows it on the issue.

**Two-minute try, no Rovo needed:** install the app on a Jira site, open **Apps > Decision Ledger**, press **Add sample decisions**, then open any issue and its **Decisions** panel. An issue whose text mentions the sterilization cycle and the standard hold shows a drift warning naming the decision that replaced it. Full steps are under Testing it.

## Who gains, and by how much (measured on the bundled demo and tests)

- **A team lead before a release**: one click on **Scan open issues** checks the 50 most recently updated open issues for work that still follows a replaced decision. Without it that is 50 issue pages to open and compare by hand.
- **A reviewer or auditor**: a change with a high risk class leaves 4 chained entries (propose, 2 approvals, effective) in the demo trail. Editing one approver name in a copy makes **Verify audit trail** stop at entry 2 (`node scripts/tamper_demo.mjs`), so a silent edit is located instead of only suspected.
- **A Rovo agent owner**: every preflight check, 1 per planned action, writes 1 receipt (who, issue, verdict, decisions) that the issue panel lists. The check also runs from the panel without Rovo (88 unit tests cover it).
- **Not measured**: time saved in a real team and real usage. The app has not been run with an outside team.

## Atlassian MCP bonus

- Module `rovo:mcp` (key `decision-ledger-mcp`, in `manifest.yml`) exposes 7 tools: check-issue-against-decisions, record-decision, find-decisions, propose-change, impact-check, audit-report, preflight-check.
- Each tool is a Forge `action` served by the same handlers as the Decision Keeper agent and the issue panel.
- No tool can approve a change; supersede is agent-only. Writes in Rovo chat show a confirmation first.
- Runs on Forge with no external calls. Verified path: Rovo Studio, Add tools, Connected apps. Not run with a third-party MCP client.

## What it does

- **Decisions panel** on a Jira issue: the decisions that apply to the issue, with reason, date, source link and the words it matched on.
- **Drift**: when an issue still matches a decision that has been replaced, the panel and the agent's check say so and name what replaced it, so work planned against the old rule is caught.
- **Agent preflight check**: before a Rovo agent or MCP client acts on an issue, it states the planned action. The app checks it against active decisions, replaced decisions and changes waiting for approval, answers clear or ask a person, and writes a receipt (who, which issue, verdict, which decisions) to the hash-chained audit trail. The issue panel lists the receipts.
- **Decision Ledger page** in Jira: all decisions with All, Active, Superseded and Revoked filters.
- **Confluence import**: reads the decision lists on a Confluence page. Items marked Decided are added with a link back to the page; undecided items are left out. Importing the same page again adds nothing.
- **Change control**: a change is proposed with a reason, a risk class and a reference (clause, SOP or control id). It becomes effective only after approval by people other than the proposer: one approval for low and medium risk, two for high. Approval is a button in the Change control section of the Decision Ledger page; the approver is the signed-in Atlassian account, shown by display name. A change can name the decision it replaces (`replaces`); once the change is in force, that decision is marked superseded and links to the change.
- **Audit trail**: each proposal, approval, replacement and agent preflight receipt is appended to a trail in which every entry holds the hash of the previous one. The **Verify audit trail** button on the Decision Ledger page recomputes the chain and names the first entry that no longer matches.
- **Rovo agent and MCP**: the Decision Keeper agent has 8 actions (record, check, find, supersede, propose, impact check, audit report, preflight check). 7 are also MCP tools; supersede is agent-only. Neither can approve. Writes in Rovo chat show a confirmation screen first.

Data stays in Forge storage and the app makes no external calls. It stores the reference text a team types and does not interpret any regulation. It is not a compliance product.

## Testing it

Without Rovo, the Decisions panel and the Decision Ledger page cover recording, lookup, drift, change approval and Verify. The agent and MCP parts need Rovo (a Forge demo site, `forge site provision`, includes it). The same preflight check also runs from the Decisions panel (**Run preflight**), so it can be tried with your own plan and your own decisions without Rovo; its receipt in the hash chain is marked as coming from the panel.

Fastest check: open **Apps > Decision Ledger** and press **Add sample decisions**. It adds one superseded and one in force decision, and pressing it again adds nothing. An issue that plans to keep the standard period then shows a drift warning. On the same page, **Scan open issues** lists every open issue (the 50 most recently updated that you can read) that still follows a replaced decision, so stale work is found without opening each issue.

1. Install with the installation link on a Jira site. For the Confluence import, also allow it on Confluence on the same site.
2. Open any Jira issue. Under the title, open the app actions button and pick **Decisions**. Use **Record a decision** (decision, reason, words it applies to). The panel then lists it on issues whose summary, description or labels contain those words.
3. In Confluence, add a page with a decision list (type `/decision`). Mark some items Decided. In Jira, open **Apps > Decision Ledger**, paste the page URL or id and press **Import decisions**.
4. Rovo chat: **Ask Rovo**, open the agent selector, **Browse agents**, chat with **Decision Keeper** while an issue is open. Example prompts:
   - `Does this issue conflict with anything we decided?`
   - `Propose a change: allow a 22 minute sterilization cycle. Reason: validation run VR-22. Risk class: high. Reference: SOP-STER-014. Applies to: sterilization, cycle.`
   - `Show the audit report for CC-001.`
   - To approve, open **Apps > Decision Ledger**, section **Change control**, and press **Approve** on CC-001. The proposer is refused; a second user can approve; high risk needs two.
5. MCP tools: in Rovo Studio, create an agent, open **Add tools > Connected apps > Decision Ledger**.

## Skill for other agents

`skills/decision-ledger/SKILL.md` tells an agent that reaches the MCP tools to call `preflight-check` before acting on an issue and to stop and ask a person unless the result is CLEAR. It has not been run with a third-party agent client; the Rovo Studio path in step 5 has been run.

## Local checks

```
npm install
npm test                       # 88 unit tests, no network
node scripts/tamper_demo.mjs   # builds a trail, edits a copy, verification names entry 2
```

## Quality evidence

Measured on 2026-12-11 with Node 22.23.5:

- `npm test`: 88 of 88 unit tests pass, no network.
- Static check of `manifest.yml` against the `@forge/manifest` 13.9.1 schema plus cross-references (handler exports, function/action/prompt references, scopes against the APIs used): 0 cross-reference errors, 0 unused functions or actions, 0 scope gaps. The schema reports 1 item (`rovo` under `app` is unknown to that older schema); deploys have passed with it. This check stands in for `forge lint`, which was last run on 2026-12-07 (no issues).
- Not measured: third-party static analysis (for example Snyk or SonarCloud) and test coverage.

## Updates

- Open-issue scan on the list page and a Run preflight button on the issue panel, both usable without Rovo (88 tests, up from 86).
- Panel: verdict card at the top, a one-line row of counts, before and after of a replaced decision, and no repeat of the same decisions in the list below.

## How it is built

One set of handlers serves the panel, the list page, the Rovo actions and the MCP tools (`src/handlers.js`, `src/regulated/handlers.js`). Approval rules and the hash chain (`src/regulated/audit.js`), matching (`src/core/ledger.js`) and the Confluence reader (`src/confluence/decisions.js`) are plain functions with unit tests. The hash uses canonical JSON with sorted keys because Forge storage does not keep key order.

## Security

- Ids are assigned by the app. A caller cannot pick an id, so a new record cannot take the id of an existing one.
- A decision imported from Confluence is shown only to people who can open the source page. The app checks this as the signed-in user, once per page per request; if the check fails, the decision is hidden.
- Text sent back to the agent is marked as text users typed. Each field is quoted on one line, with line breaks, control characters and quote marks removed, and cut to a set length.
- Only https links to an Atlassian Cloud site are saved as source links. Other links are dropped with a warning and are never shown as links.
- Writes check a revision number in the same storage transaction. If another write landed in between, the app reads again and retries, so two writes at once do not drop each other.

## Limits

Matching uses issue text and labels. The trail covers changes made through change control; it does not compare the ordinary ledger against the trail. A Confluence decision item has no reason field, so the reason comes from the paragraph before the list. Demo data in the video is fictional.

## License

MIT
