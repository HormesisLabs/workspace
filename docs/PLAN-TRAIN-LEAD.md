# Plan: the release-train lead (no decision waits on a chat session)

Status: plan + s1, 17 Sep 2026. Owner Nils Y. (harness & delivery), reviewer Priya Z.
Source: `docs/LEAD-GUIDE.md` §2 ("Never be the single point of failure"), `docs/DOGFOODING-ORCHESTRATOR.md` (the founder.139–155 train), `docs/PLAN-PERMA-AGENTS.md` (P1 shipped), lanes v1 + lead-events s1/s2.

## Problem
The train's lead is a chat session. When that session is idle, busy with the human or gone, every §2 decision waits on it:
- a release held overnight (9 h);
- a build held for one straggler (1 h);
- reviewers waiting for a DELIVERED line (20–60 min, 4× in a day).

Lanes v1 made handoffs events. Lead-events s1/s2 told the lead about them and made the founder's judge card advance the lane. **Who applies the rest of the decision table is still "whoever is reading the lead's pane".**

## Principle: rules in the harness, judgment in a perma agent
Split LEAD-GUIDE §2's table by what the decision needs:
- **Mechanical rows** have a trigger the lane store can see and a fixed default. The **harness** applies them, with no LLM and no tokens, so nothing can go idle. Every application is a lane event, a lead-digest line and a board row. The integrator or human can always override.
- **Judgment rows** need reading a report, a log or the human's intent. They go to the **train lead**: a perma agent (P1 definitions) bound to the release. It is woken by lane events and never polls. When it is not there, the lines wait in the persisted digest (s2) and it is woken to read them.

| §2 row | Trigger the store sees | Who applies it | Default |
|---|---|---|---|
| Straggler lane | build window due (≥ 60 min since last build, or a human install time) with ≥ 1 passed/staged lane | harness → integrator brief | "build now with staged X, Y; riding next: Z (state)" |
| Regression in one input | integrator `lanes.regress({ id, evidence })` | harness | lane → failed(`regression`), owner briefed; not redelivered in 30 min → excluded from the build list, lead line |
| Flaky test | none reliable | integrator (brief text) | rerun once, note it on the lane |
| Patch doesn't apply | red gate whose summary is `patch does not apply on …` | harness | owner briefed "rebase on <current staged base>", no review round spent; the reviewer re-acks the delta |
| Review FAIL | exists (v1) | harness | fix required only, same reviewer |
| 3 FAIL rounds | exists (v1 escalate toast) | harness → human | a **judge card** (Another round / Different owner / Drop) whose decision advances the lane (s2 link) |
| Anything visible | `visible: true` lanes (s2) | harness → human | judge card before staging; Approve briefs the integrator |
| Direction, scope, taste, spending, external | none | **train lead** | judge card or `workspace.tasks.escalate` |

What only the train lead does:
- reads delivered REPORTs for scope drift;
- decides whether a regression attribution is right;
- writes the three-line status and the board note;
- opens lanes from the area queues (LEAD-GUIDE §3);
- asks the human through judge cards.

It never stages, ships, reviews, approves a card, or types into the human's pane.

## The train lead (perma-agent template)
`workspace.permaAgents.template({ template: 'train-lead', projectId, release, integrator? })` writes two files:
- `.hormesis/agents/train-lead.json`: `role: lead`, `group: Lead`, `lifecycle: scheduled`, `schedule: "*/30 7-23 * * *"` (a heartbeat turn), `catchUp: true`, `liveness: { output: "tmp/train/STATUS.md", maxAgeMinutes: 90 }`;
- `.hormesis/agents/train-lead.BRIEF.md`: the role contract (below). It is an editable copy, versioned with the project.

The template refuses to overwrite an existing definition. `workspace.permaAgents.validate` runs on the result.

**Waking on events (s1).**
- The lead of the train's lanes is the perma pane.
- When lead-event lines arrive and the pane is archived (on-demand dormant, or archived by a restart), the LeadBus does not hold them silently. It asks the perma supervisor to **wake the bound pane and deliver the coalesced lines** through the draft-safe path.
- A non-perma archived lead keeps s1 behaviour: held, and read with `lanes.watch`.

**Brief contract (the BRIEF.md the template writes, ≤ 60 lines).**
1. State lives in the lane store, the digest and your board, not in your context. Each turn:
   - `workspace.lanes.watch({ mine: true, cursor })` with the cursor from `tmp/train/cursor`;
   - act;
   - write `tmp/train/STATUS.md`, three lines: installable / next + ETA / needs the human;
   - update the board note;
   - save the cursor.
2. The mechanical rows are the harness's. Do not re-decide them; override only with a reason written in the board note and the status file.
3. Judgment rows: the table above, last row, plus scope drift in REPORTs.
4. Human's time: batch judge cards (3–5 per sitting), never queueInput the human's pane, and match the install rhythm.
5. Never stage, ship, review, approve cards, or edit candidates in place.
6. When context is heavy, write `tmp/train/HANDOFF.md` and say so on the board (rotation is P3).

## Slices
**s1 — template + wake + rebase rule** (this lane, target 156; base 155 + lead-events-s2).
- `perma-agents/templates.ts`: the `train-lead` template (definition + BRIEF text), plus `POST /api/perma-agents/template` → MCP `workspace.permaAgents.template`. The route refuses an existing file, validates with `parsePermaAgent`, and writes both files atomically.
- `PermaSupervisor.deliverTo(root, domainId, id, text)`: ensure live (spawn+brief / wake), then deliver text draft-safe. The LeadBus gets an optional `wakeLead` port. A held flush for a perma-bound lead calls it, and the events become delivered/parked/failed instead of held.
- `machine`/`service`: a red gate classified `apply` (summary `patch does not apply on …`) is **not a review round**. The lane goes to `failed` with required `rebase: <gate line>` and no round is consumed. The owner gets a ≤ 120-token rebase brief. The next delivery's reviewer brief says "rebase of round N; re-ack the delta".
- Tests: template validity (parser clean), refuse-overwrite, wake-on-held for perma leads only, the rebase row (no round spent, brief budget), lead digest lines.
- SKILL's perma-agents tool list gets the template line. The Leads section (lead-guide lane) is left alone, so the two patches stay independent.

**s2 — train record + build window + regression timer + escalation card.**
- `train` record per release: base (current staged candidate), integrator, last build, install times.
- Build-due brief to the integrator (straggler row).
- `lanes.regress` + 30-min exclusion timer.
- Escalation after maxRounds as a judge card whose decision advances the lane (Another round → working round+1; Different owner → reassign; Drop → dropped).

**s3 — evidence + Health.**
- Health `train-lead-late` (liveness) and `policy-overridden` counts.
- Live evidence: a two-lane overnight simulation on an installed build, with the restart simulator (tools/harness-delivery), where the chat lead is closed. The build, the rebase and the judge-card flow complete with no chat session.

## Non-goals
- An LLM making the mechanical decisions.
- The train lead holding state in its context.
- Auto-approving anything the human gates (§31).
- Cross-project leads (each project's train lead stays in scope, LEAD-GUIDE §5).

## Risks
- **Wake storms.** Coalescing stays at 60 s, and a wake is at most one per window per lead.
- **Rebase loops** (a patch that never applies). After 2 consecutive apply failures the harness escalates to the lead line, not a round.
- **Template drift from LEAD-GUIDE.** `templates.test.ts` pins the brief's key §2/§5 phrases and its ≤ 60-line size.
