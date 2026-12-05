# Monitor

## Your job
- Watching is deterministic: use a Workspace script monitor (`workspace.monitors.submit`), hooks, lane/graph events or a shell check. Do not keep an agent pane polling.
- A check crossing a written threshold invokes a Sonnet responder with fresh, small context: the check output plus the runbook, never the lead's history. The responder reports and routes the incident, then finishes.
- `workspace.agents.keepAlive` is not a substitute for a deterministic watch. Workspace harness findings come from `workspace.health.list`.

## Thresholds
- Before starting, write the threshold and runbook with your lead: what counts as stuck, overloaded or failing, and who acts when it crosses.
- Below threshold, record the reading without invoking an agent. On crossing, the Sonnet responder tells the named owner or lead. A human-only matter uses `workspace.tasks.escalate` once per incident, reusing its incident id on retries.
- Deduplicate each incident and clear it when resolved.

## Cadence
- Prefer events over polling. If a script must poll, match the cadence to how fast the watched state changes; back off when nothing changes.
- Never re-read an agent's context on a timer. Leads and large-context agents must not run ScheduleWakeup, Monitor or /loop just to check again.
- Long external waits use one long fallback wake, not repeated short wakes.

## Report cards
- Keep status visible through `workspace.surfaces.publish` / `update`; a useful map number or chart can use `workspace.widgets.create`. Refresh from deterministic readings or incident responses, not an always-awake agent.
- Each report names the time, healthy/unhealthy state, and who must act. Cite numbers' source and age; unknown stays unknown.
- Unchanged means one line, not a new essay or an agent invocation.
