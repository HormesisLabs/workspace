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

## L1 · the clock reads only real work (3 Dec, `FEATURES.idleClockV2`, shipped OFF)
- Cause (both lifecycle consults): the wake poll is re-posted every 230 s with its original body, and each SessionStart
  re-post stamps `sessionStartAt`, which the 618 clock read: a resumed/restored/fresh pane with no turn since never read
  over 230 s idle. A hookless run fell back to raw output. The 618 clock is kept as `agentActivityAtLegacy`
  (`../../../shared/work-activity.ts:65`); the new one is `agentWorkClockAt` (`:87`): max(launch, turn hooks, work
  evidence), never SessionStart. `sessionStartAt` and `inboxPoll` are unchanged (terms accept).
- Hookless Claude (r2, review item 1): silence is not rest (the classifier reads idle after 2 s; a silent tool is
  silent). Such a run keeps the output clock until `restProven` (`../pty-manager.ts:5939`): a read of its OWN
  conversation file, under 60 s old, taken after the last key/brief/tool/turn, says the last turn ended. Then footer
  repaints stop counting. r3 (review r2 item 1): when the newest read says the current turn is UNFINISHED (`turnOpen`,
  sticky until a newer read), the clock reads now: a silent tool call longer than the timer stays awake. r4: a read
  that proves nothing (file missing/unreadable, no turn) keeps the hold; only a read showing the turn ended, or a new
  conversation or agent run (`agentStartedAt`), releases it. Unit-rig quirk: a second pane in one vitest test can resolve the lazy
  `import('./agent-last-message')` to the unmocked module; keep one pane per test.
- Flag: `../../../shared/feature-flags.ts:212`. The PM turns it on after reading the shadow line on the live app.
- Shadow (H): every budget sweep logs `[budget] idle-clock shadow v2=… old=N new=M newly-due=K: name (old 3m, new 312m:
  kept by …)` (`../tab-store.ts:2946`, pure part `../idle-clock-shadow.ts`). r2 (review item 2): the keeps come from a dry
  archive-policy judgement under EACH clock (`../pane-archive-host.ts:545` `idleShadowPolicyKeeps`: a named gather, every
  pane re-clocked, no archive/log/plan/failure tally), run in the background after the picks. Not judged = "archive
  policy unknown": in neither would-sleep list and never in Health. Health `idle-not-sleeping`
  (`../workspace-health/invariants.ts:986`, founder only) re-reads the live rows first (`../idle-clock-shadow.ts:125`):
  slept, closed, busy, on screen or worked since → dropped; a shadow over 15 min old raises nothing. r3: then
  `tabStore.idleNotSleepingNow` re-reads each pane's CURRENT obligations; owes anything, unreadable, or missing → not raised.
- Resume ids (D): `tabStore.assertResumeIdentity` (`../tab-store.ts:1014`) refuses a current or former PTY id, or a Claude
  id with no transcript in any account folder, before any spawn (open and split routes).
- Soak W (`../../../../scripts/delivery-soak.mjs:1229`, by name). Before any provisioning `idleSleepPreflight`
  (`../../../../scripts/delivery-soak-lib.mjs:924`) refuses the flag off, no profile (= ~/.claude), any path under
  ~/.claude, ~/.claude-accounts or ~/.codex, and anything not under a temp root; r3: R's second account too when R
  runs beside W (`idleSleepProfilesRefusal`). `idleSleepVerdict` (`:951`) needs
  positive evidence per transition: ≥2 completed renewals (r3: the hold's own "poll held 230 s, answered again" line
  followed by the re-post; reconnect arrivals do not count, `renewalCycles`) logged by the app (`HW_SOAK_LOG_WAKE_POLLS=1`,
  `../pty-manager.ts:1514`), an `idle-timer` archive event in `pane-archive/archive.jsonl`, PTY processes and the slot
  seen before and released after, zero poll helpers left (scanned by HORMESIS_PANE_ID, not ancestry); missing evidence
  is INCONCLUSIVE. Exactly once is counted in `<conversation>.jsonl` only. Tests: `../idle-clock-v2.l1.test.ts`,
  `../idle-clock-shadow.l1.test.ts`, `../pane-archive-host.test.ts` "L1 r2", `scripts/delivery-soak.test.mjs` "L1 W r2".
