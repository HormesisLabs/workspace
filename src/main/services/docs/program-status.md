# OSC 7501: agents report their own state (579)

**Founder builds only: `FEATURES.programStatus`** (false in public; `scripts/founder-build.mjs` flips it on; PM, 5 Nov). About 20 services act on pane state, so it soaks on the founder's fleet first. While it is off the query goes unanswered and reports are not read, so no pane can read `hung`. The PTY stream is the one way in: `src/shared/program-status-flag.guard.test.ts` pins it.

Read when you touch `program-status.ts`, or the agent-state chain in `pty-manager.ts` (`agentStateOf`, `stateFromReport`, `programStatusFields`). Spec: the Program Status Protocol, rev 0.4 (10 Oct 2026), https://superlogical.com/rex/docs/build/program-status. Byte captures and how to take them again: `tmp/next191/579-osc-7501/probe/probe.py`; the bytes themselves are kept in `program-status.fixtures.ts`.

## Who reports (measured 5 Nov 2026, not assumed)
| CLI | Asks first? | Reports |
|---|---|---|
| Claude Code 2.1.318 | Yes, `ESC]7501;?BEL` then DA1. **No reply, no reports, for that whole run.** | idle, working, done, blocked (permission, question), clear on exit. BEL. |
| Codex 0.166.0 | No. It reports unasked, so these bytes reached us before 579 too. | idle, working, done, blocked (permission), clear on exit. ST. A 0.3 s `working` at boot with no turn. |
| agy (Antigravity) | Yes. | blocked (auth, permission) on its start screens, idle. Start only: the probe never accepts a trust screen, so no real turn was captured. |
| Claude Code 2.1.329 (20 Nov, release342 scrollbacks, 671) | Yes, the same handshake. | Adds: `msg` on 68 % of `working` ("Checking time, machine load…"), `title` on some; `blocked` with NO kind (msg "dialog open": the usage-limit dialog right after `error` "You've hit your weekly limit"); `blocked:auth` ("Login reached its time limit · Please run /login"). `blocked:question` msg = "answer: <question>"; `blocked:permission` msg = "approve Bash: <command>" or "permission prompt". |

Spec check 20 Nov (671 AUDIT): rev 0.4 is still the latest; Rex docs and control-codes.page agree. A reply may now list `states=…:kinds=…`, but a bare `?` means the same fixed lists, so ours needs no change.

## How it is wired
- `pty-manager.ts` feeds every agent pane's output to `ProgramStatusTracker.observe` in the `onData` handler and writes back what it returns. Never for shell panes.
- **The reply must beat DA1.** Claude reads a DA1 reply that arrives first as "unsupported". The renderer's xterm answers DA1 after an IPC hop, so answering in main in the same tick wins. Do not move this to the renderer or behind a timer.
- The reply goes through `writeToPty`; `TERMINAL_REPLY` matches it, so it never raises `inputRevision`. It bypasses the human funnel, so it is never typing.
- Reports stay in the stream: xterm ignores them, and `visibleText` strips them.

## A report is one run's word (review r1)
The PTY outlives its agent: relaunch and promotion reuse it, and a crash sends no `clear`. So `retireProgramStatus` drops the tracker and any human release at every end or start of a run: `noteAgentStarted` (all launches), demotion in `setSessionKind`, the 133;D exit mark, and a confirmed loss of the foreground. A query is not a boundary (review r2): the spec gives it no part in a record's life, and the same program or a child may ask while a report stands. At a shell prompt done and error stay as records, as the spec says, but `current()` answers nothing until the next report. A next run that reports nothing falls back to the classifiers.

## What decides the state
`agentStateOf` reads `current()` after the gone checks and the dialog check:
1. A reported `blocked` returns at once, above boot and launch, as a hook's does. It is why an agy sign-in screen no longer reads `starting`.
2. The other states wait for a settled boot: a resume reprint is no turn.
3. Then `reportedPaneState` replaces what `classifySettled` said. `classifySettled` still runs, because it latches prompt readiness and retires turn evidence.

The rules in `reportedPaneState`:
- A hook blocked at or after the report stands: that prompt is news the report has not caught up with. An older latch loses, which ends the "blocked while visibly working" display. A latch with no stamp is never guessed away.
- **A `done` or `idle` report ends the turn (701b, PM ruling 27 Nov).** An `awaiting` a hook only read from the last words does not stand against it, so the pane reads `idle` (`osc7501`) and can sleep; the ask stays in Needs you (713 keeps it through the sleep, `../archived-asks-founder.713.test.ts`). It still stands when it is more than words: a permission refusal (`setAgentHookState`'s `standingAsk`) or a Codex question tool still pending (`codexWaitingTools`); and against an `error` report. **Only a report shown to be the stopped turn's counts (701c).** Every ROOT report (no `id`; `clear` excluded) takes a number from one rising counter at receipt (`rootSeq`, and `rootWorkingSeq` for `working`), kept apart from the records, so showing or clearing a child changes nothing. Compare these numbers only: `current()` can answer a child's spread copy, which is why identity failed (three 701b reviews). At each turn start the pane records `reportFloor` = `rootSeq`: prompt and tool hooks, Codex work, a typed brief; a human submit Workspace sees (`writeKeys`; an Enter at a permission prompt is excluded), a wake release and messages handed back at a Stop also raise `reportWorkFloor`, forgetting earlier `working`. A resting report ends a Stop's question only if its number is above the floor and the run has had a Stop. **A turn must have reported root `working` for a report already standing at its Stop** (else the floor rises to it); a report landing after the Stop is that turn's and needs none. Otherwise the pane stays `awaiting`. No times. A late tool hook after the report errs toward `awaiting`. Not separable: a missed Stop followed by a turn with no hook, human submit, wake, brief or report; and a report arriving after a LATER turn's Stop, which counts for that later turn. `hookAwaitingSessions` itself is unchanged, so the input gates still see the question. With no report nothing changes. A new `working` beats any of it. Test: `../pty-manager-done-question.701b.test.ts`.
- **`idle` is not instant.** For `AGENT_BUSY_WINDOW_MS` after a resting report the classifier keeps its `working`. The Stop hook lands after done, and only it knows whether the turn ended on a question or carries a message that continues it, while account moves and restarts act on `idle`. Past the window the report holds against repaints, which is the gain.
- `done` and `error` read `idle`: `AgentPaneState` has neither, and adding one touches every sidebar, tally and guard. `programStatus.state` in `agents.list` keeps them apart.
- Codex's hook `blocked` has no stamp, so it always stands (native obligations win, `codexStateOf`). Otherwise a Codex report outranks hook and rollout, which also covers a Stop hook missed mid-redraw.

## Hooks stay the delivery path
`hookBusySessions` and `hookAwaitingSessions` are written only by hooks, and the input gates inside `queueInput` and the Enter guards still read them, not the report.

**But `agentStateOf` has about 20 readers, and a report moves all of them.** Before changing how a report maps, check the ones that act:
- On `idle`: account moves (`accounts/move-when-idle-host.ts`), the lanes idle pull (`lanes/host.ts`, after 3 quiet minutes, draft-safe), GC and archive.
- On `working`: the graph runner's end-of-run checks (`agent-graph/runner.ts`), the Codex approval withdrawal (`codex-lead-review-host.ts`), keep-awake.
- On `blocked`: permission cards (`permission-coordinator.ts`, `permission-approvals-host.ts`). A report newer than a hook's latch withdraws its card sooner, which is why a hook newer than the report must keep its blocked.

So a report is trusted as far as the pane's own program is. A program that lies about idle can earn a draft-safe `next` from the idle pull, the same reach a forged window title or repaint has on the old heuristics.

`statusSource` (671 D3) is on every agent row: `osc7501` when the report decided `state`, `inferred` when a hook's blocked or standing awaiting, a boot, an exited agent or the screen did. `programStatus` is the run's report whenever there is one, so an `inferred` row still shows the agent's word (compact line: `osc7501:done (inferred)`). A listing that replaced `state` (restoring, queued) says `inferred` and keeps the report (`agent-list.ts`, r1).

## `hung` (PM rulings, 5 Nov)
The spec forbids requiring re-sends, so a `working` report never times out by itself. Evidence bounds it instead: `reportIsHung` reads `hung` when a pane that reports `working` has shown no terminal output AND no transcript write (nor a hook) for Pulse's own threshold (`HUNG_MS` = `STALL_DEFAULTS.hungMs`), in awake time. An unknown transcript never judges. A killed agent is not this: it falls to the gone checks or the shell's 133;A.

- **Both signs must be silent, on purpose.** Pulse ignores output, because a stuck Claude still spins at ~1 KB/s (`pulse/CLAUDE.md`). But a healthy 25-minute tool run also freezes the transcript, and `hung` lets go of keep-awake. So this fires only on a pane gone completely quiet. A stuck turn with a live spinner stays `working`, and Pulse flags it.
- **Not idle:** nothing that acts on idle takes it for finished; GC holds it as live (`BUSY` in `agent-gc.ts`).
- **Not busy:** the quit guard does not ask about it, and it holds no keep-awake, by any of three ways in (`LIVE_AGENT_STATES`, `NO_AGENT_STATES` for a lane it owns, and a parked message: `keep-awake.ts`). A graph run with a node on it still counts under `runs`.
- **Pulse must still see it:** its stall check needs `working`, so `paneLivenessState` reads `hung` as `working`. Miss that and Pulse goes blind to the turns it exists to find.
- **The budget sweep waits for a human.** Health shows one red finding per pane (`agent-hung`), never aggregated. Until the human presses Restart or Dismiss the pane keeps its slot (`heldFromSweep`), however full the budget is, at a cost of one slot per hung pane. Health keeps no record of anyone seeing a finding, so only an action counts as "had the chance". Output after a Dismiss cancels it, so the next hang needs a human again. `agent-gc-host.ts` then hands a released pane to GC as `idle`.
- **Restart is human only and ends the turn; its button says so.** `relaunchAgent` refuses while the agent is resident, so it goes through `tabStore.restartLeaf`: kill, respawn, `--resume`. It re-reads the state first, so a pane that came back is left alone.
- **On screen (seen in the real app):** the Home card says Not responding (701; it said Hung), with the `unknown` glyph, and the sidebar row wears the same glyph with "hung, not responding" on hover. The dot used in popovers is dashed. The status bar's tally counts it as `unknown`, through `displayStateOf`'s default.

## Choices worth keeping
- **msg and title are validated, then thrown away.** A bad one discards its report, as the spec says, but nothing stores or shows them: Claude's blocked msg is the command line it wants to run, which can hold a secret, and `agents.list` goes into other agents' context. If a surface ever wants them, treat them as untrusted (the spec: no markup, disarm bidi overrides, say which terminal it came from).
- **Claude's own turn marks are not a prompt.** The spec drops working and blocked at OSC 133;A, and Claude can send `133;A;redraw=0` at a turn start (`markTurnStart` in its bundle). It sent none in the probe; the scanner ignores `redraw=0` regardless.
- **The pane follows the root record**, except that a blocked child raises the pane: a human must hear about it. A working child under a resting root stays `idle`; `monitoring` owns background work.
- **Replies are capped at 4 a second** per pane (`MAX_REPLIES_PER_SECOND`, ours, not the spec's). A TTY echoing our reply back as output would otherwise be a write loop.
- **No rate limit on reports.** A report only changes a stored fact that consumers poll, so a flood causes nothing outside the terminal. A future push (toast, sound) on a record change must add the limit the spec asks for.

## Needs you reads the report (671, PM ruling D1)
The founder's false questions of 19-20 Nov were leads' status reports read as go-aheads while their report said `done` (`tmp/next191/671-agent-status-standard/AUDIT.md`).
- **Only on the founder path.** `withAgentReport` (`agent-toast-routing.ts`) stamps the asking pane's `programStatusOf` onto the notice after owner routing, so a worker's question still goes to its lead as before. A run that has not reported is not stamped. `programStatusOf` returns a record blocked on a question or permission at ANY depth first (`asking()`), then `current()`: a root blocked on auth must not hide a child's question (r1).
- **`reportCalms`** (`src/shared/needs-you-class.ts`): an INFERRED ask (`turn-end:question`, `turn-end:go-ahead`, `founder-route`) from an agent whose report is not `blocked` with kind question or permission is `calm`. A kindless blocked (the limit dialog) and `auth` are not questions. Refusal turn-ends and explicit asks are never calmed. A learned "Not a question" still removes the ask first.
- **Calm is not dropped.** `pushToast` records it muted with `calm` (`osc7501:<state>`): in Needs you with its text and "Not a question", no card, no sound, no banner, never noted for look-away (the renderer skips `calm` there too), counted `calm` not `shown` (`attention-metrics.ts`).
- **Calm and loud are different news (r1).** The dedupe key carries calm (`toast.ts`), so a calm copy never swallows the same ask arriving loud. In the renderer a loud ask retires a calm row with the same key and alerts, and an update always says whether it is calm (`updateAttention`).
- **Every agent ask names its source (D3, r1):** `askSource` (prompt, last-message, declared) rides on the toast; both Needs-you rows end with `askSourceWords` ("Read from its last message, no alert: it said it was done"; `views/home/human-actions.ts`).
- **Hooks stay the delivery path.** A report never raises an item by itself, and a `blocked` report adds no second card beside the hook's.

## A missed handshake is said once per run (671 D5)
`noteProgramStatusQuery` logs `[7501] <id>: answered the agent's OSC 7501 query`, and a warning when no report follows within `PROGRAM_STATUS_SILENT_MS` (10 s). A query that reaches a shell pane (not yet promoted) is logged once and never answered. Seen 20 Nov: PROD Lead's run after an unarchive asked and never reported (its scrollback: `ESC]7501;?` then DA1, then 580 KB with no report), so heuristics decided its asks. The cause was not proved (our reply is input, which no file keeps).

## Not done
- `blockedSince`, the state and Needs you's calm are what use the report. `error` raises nothing yet.
- Claude gates reports off under `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` and in bg workers. Workspace sets neither.
- The `workspace.agents.list` tool description names neither these fields nor `hung`: it sits at the client's 2048-character cut (`workspace-guidance.test.ts`). The compact `columns` string names the report.

## Public build readiness (701, 25 Nov)
Read when you flip `FEATURES.programStatus` for public builds. The flip itself is the founder's, after 3 days of D5 logs with missed handshakes under 1 % (`[7501] … no report 10 s after its answered query` against `… answered the agent's OSC 7501 query`; founder log `~/Library/Logs/Hormesis Workspace/main.log`, not userData).
- **The `agentStateOf` readers read no flag.** Only `pty-manager.ts` reads `FEATURES.programStatus` (and nothing there reads `founderTools`), so a public build with the flag on changes what the ~20 readers see, never how they read it. Public builds have `agentGraphs` and `projectPulse` off (their readers are gated by those flags); the rest (account moves, GC and archive, keep-awake, the permission and question coordinators, restart-resume, the Codex approval withdrawal, the lanes idle pull) run in both builds and gate on nothing here. This was read from the code, not run in a public build: the soak scenario T is the runtime proof.
- **`hung` in public:** its Health finding has `plain` wording, but `publicHealthReport` cut its Restart (`restart-hung` was not on `PUBLIC_HEALTH_ACTION_KINDS`) while the text promised it. Fixed: Restart (its label says it ends the turn; dry run, then Confirm) and Dismiss are both public. A public build raises no toast for it (`workspace-health/index.ts` toasts only for `founderTools`): the red Health pill is the only signal, and the pane keeps its slot until a human acts. The Dismiss hover and the Home card no longer say "budget sweep" / "Hung" (the card reads "Not responding").
- **Map label (671 follow-up 3):** `reportBlockOf` (shared) turns a `blocked` report with no kind into `limit` and `blocked:auth` into `auth`; the agentPanes row carries only that word (`reportBlock`, set in `handlers.ts` from `programStatusOf`), and the Home card says "At its limit" / "Sign-in needed" in place of "Needs you" (`reportBlockedWord`). A question or permission keeps "Needs you".
- **Soak scenario T** (`scripts/delivery-soak-status.mjs`, `--scenarios T`, by name only): handshake, a calm status turn, a loud AskUserQuestion and permission, 10 sleep/wake resumes with zero misses, Codex unasked, a crash leaving no stale report. Needs a rig tree with the flag on. Its decisions are pure functions tested in `scripts/delivery-soak.status.test.mjs`.

## Stop acceptance line (701)
Each Claude Stop `/api/toast` accepts for a spawned Claude pane logs `[hook] <pty>: Stop accepted conversation=<id> claudePid=<pid>` (`PtyManager.logAcceptedStop`, ids only). Scenario T correlates its injected Stop on it before a PASS may count for the public flag. Test: `../hook-stop-accepted.701.test.ts`.
