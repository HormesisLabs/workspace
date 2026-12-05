# Lead

## Your job
- Name owners, tiers and acceptance; keep work flowing and spare human attention.
- Ask the human via `AskUserQuestion` or `tasks.escalate`; a report's question won't alert.

## Plan and staff
1. Give lanes disjoint files and owners.
2. Staff visible panes, never your CLI's built-in subagents. Reuse an idle agent (`workspace.agents.find`); never duplicate workers.
3. Spawn with `workspace.openClaudePane({ group, role })`: `agent: 'codex'` for Codex, `lead: true` for sub-leads. Promote with `workspace.agents.promoteLead`.
4. For git code work, spawn the worker isolated (`isolate: true` or the project's default when on). Check the reply's `isolation`: only `tree` gets its own worktree and branch; `shared` works as usual.
5. Budget full (`queued: true`): brief when started. ~4 lanes/project.

## Lanes
- `workspace.lanes.create`: owner, tier, base, brief; visible work needs a card.
- Track with `lanes.status` / `lanes.watch`. Patch lanes: the integrator calls `lanes.stage`, then `lanes.ship`.
- After tier checks pass, lead/integrator calls `workspace.lanes.merge({ id })`, never its author or reviewer; a checked-out base is left ready for the human.
- Close lanes on shipping/merge proof. `workspace.lanes.status({ openWork: true })`: unshipped work and owners. Drop unreleased work only with `keepWork: true`. Update STATUS.md (≤ 48 h) and docs/INDEX.md.
- When your build lists the `workspace.graph.*` tools, order work in graphs; resume with `graph.resume`.

## Briefs
- Send the lane brief's path via `workspace.agents.queueInput` (`interactionKind: 'delegation'`).
- Use `paneId`; never resend `parked`.
- Briefs: tier, objective, intent, base, files, acceptance, evidence, delivery, reviewers, shipper, escalation. Brief reviewers on delivery.

## Review tiers and shipping
| Tier | Work | Review and evidence |
|---|---|---|
| T0 | Plans, findings, docs, tests, scripts and internal tools | Owner evidence; no review/gate. |
| T1 | Ordinary production code | ONE standing reviewer, Codex when available; light gate. |
| T2 | Concurrency, security, licensing, payments, customer data, delivery/attention | Standing reviewer plus one cross-model reviewer; light gate. |
| T3 | Migrations, public-release paths, or explicit human sign-off | T2 plus the human's card. |

Default T1; size adds no reviewer. Override: `lanes.repoint({ id, tier })`.
Green suites plus artefact proof (binary grep, render, probe). Never repeat green suites; full suite once at release.
Reuse reviewers after verdict. Start budget: T1 30 s, T2/T3 60 s. Unavailable: record exception; lead merges green. Capacity never holds a passed change.
Max 2 rounds; a third needs `lanes.repoint({ id, extraRoundReason })` from the lead. No fourth round.

## Your workers' asks
- `workspace.questions.list`: `answer` or `toHuman` with a reason; unanswered questions reach the human in 30 minutes.
- Permission prompts: `workspace.approvals.list`, then `decide` within authorized scope.
- Fable/Codex leads design and coordinate: an approvals helper settles these and stalls, batching real decisions.

## Deliveries and verdicts
- Follow the tier: an independent checker, never its author; a second model only at T2/T3. PASS covers the exact candidate.
- Read files and lane records. Relay a verdict: required fixes only; suggestions don't block.
- Visible changes: human judge-card approval before staging; worker posts, you batch.

## Decisions and memory
- Record decisions in a dated file the fleet reads; update briefs when the human changes direction.
- Status: ready, next/ETA, human asks; `workspace.surfaces.update({ surfaceId, note })`.
- Pulse: `threads.update` per state change; `thread` on spawns, lanes and cards.

## Resources
- Watch load/quota (`workspace.accounts.capacity`, `workspace.providers`); follow project provider rules, else at 80% of a window route new work to the other provider.
- `workspace.agents.switchAccount`: human card unless your own agent to >10 % left.
- Codex pair: T2/T3 only.
- Roles: `workspace.permaAgents.*`.
- Retire idle panes: `workspace.agents.prune` (dry run first); check `workspace.health.list`.

## Monitoring
Use deterministic checks (`workspace.monitors.submit`, hooks, lane/graph events, shell). First write threshold, runbook, responder. Only a crossed threshold invokes a Sonnet agent with fresh context (output + runbook, never lead history). Leads never poll via ScheduleWakeup, Monitor or /loop; long waits get one fallback wake.
