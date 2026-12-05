# Idle sleep: which clock says an agent is idle (618)
Index: [../CLAUDE.md](../CLAUDE.md). The reapers themselves: [reapers-and-budget.md](reapers-and-budget.md).

## The two idle timers
- Suspension sweep (`performance.idleSuspendMinutes`, default 30, `../settings.ts:278`; read with `??` so unset is 30, a stored 0 is off,
  `../settings.ts:583`). Settings: "Suspend idle agents after" (`../../../renderer/components/shared/SettingsOverlay.tsx:1065`).
  Picker: `pickSuspensionCandidates` (`../agent-suspension.ts`), every 5 min when nothing waits (`sweepCanAct`, `../tab-store.ts`).
- Archive timer (`performance.archiveIdleMinutes`, default 45, `../settings.ts:621`): the archive policy's tier 1, through
  `evaluateAgentForArchive` (`../pane-archive.ts`) and `agent-gc.idleSince`.
- Both re-check every keep in the archive policy before acting; busy panes (working, blocked) are never offered, and the
  archive keeps `awaiting`, `monitoring`, a draft, a monitor or loop, open work and keep-alive (`../agent-gc.ts` `BUSY`).

## 618 · the idle clock is activity, not output (11 Nov)
- Measured on the founder's fleet: Claude Code repaints its footer at rest ("Checking for updates", then a clear) about every
  30 min. That is PTY output, so `lastOutputAt` never aged past ~29 min on an idle Claude pane: no Claude pane ever passed the
  30 min sweep timer or the 45 min archive timer. His log: `[budget] sweep ... obligations=readable(4)` every 5 min for hours
  (only Codex panes were in scope); an archive dry run kept 23 of 55 live panes on that clock alone, and 43 of its 48
  monitor keeps were "monitor/loop not checked: active in the last 30m" (the gather's prefilter read the same raw clock).
- Now every idle clock reads `agentActivityAt` (`../../../shared/work-activity.ts:47`): for a Claude run whose hooks reported since its
  launch (a turn hook or SessionStart), max(launch, last turn hook incl. Stop, SessionStart, human keys); otherwise raw output
  (Codex, a run with no hook yet). Readers: the sweep snapshot (`../pty-manager.ts:2698`), `getSessionRuntime().activityAt`, the
  GC pane (`activityOf`, `../agent-gc-host.ts:306`) for `idleSince` (`../agent-gc.ts:474`), the gather prefilter (`../pane-archive-host.ts:189`).
- Mid-turn safety is `busy`, not the clock: a long tool run reads `working`. Regression: `../idle-clock.618.test.ts`.
- Not changed: the UI's "idle 20m" (`lastAgentOutputAt`) still counts the repaint; the draft heuristic reads output clocks.

## What a slept agent frees (618, measured 11 Nov, read-only `ps`)
- 52 live Claude processes: 6.6 GB RSS, plus 115 child helpers (node MCP servers) 0.9 GB. Median per agent 147 MB with ~2
  helpers, max 347 MB. Helpers are children of the claude process: with ~160 panes asleep, 0 MCP helpers were orphaned.
