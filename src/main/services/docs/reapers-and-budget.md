# Who gets reaped: prune, archive, live-agent budget, restart restore
Moved verbatim from `src/main/services/CLAUDE.md` lines 79–194 at fd43565d (476). Index: [../CLAUDE.md](../CLAUDE.md).
## Who gets reaped, and by which of the three paths (fleet continuity s1)
- **319 · the Archived tier rides the same brain.** `planArchiveTier` (pane-archive.ts) runs each ASLEEP pane past
  `archiveTierHours` (default 24) through `evaluateAgentForArchive` under `policy` (+ a `lead` keep); `runArchiveTierPass`
  (host, after each timer/startup pass) gathers named archived panes' transcripts first, then stamps
  `leaf.archived.archivedTierAt` in one sync block (`tabStore.setArchiveTier`). 488 gathers passive resume paths first;
  the act rechecks identity/existence, never restore locks (`agent-gc-host.ts:374`; `claude-discovery.ts:838`).
- **508 · the tier pass is one write.** Its events are collected and appended once after the batch
  (`pane-archive-log.ts appendArchiveEvents`; 1,161 per-pane appends were 45–57 % of a 177–207 ms main block on
  release324's rig), and `tabStore.flushDirty` on the timer path writes `TAB_FLUSH_CHUNK` (200) rows per transaction,
  the rest on later ticks; quit/`flushConfirmed` still write all (`tab-store.perf-budget.334b.test.ts`, 508 block).
- **515 · a tier pass reads no tiered transcript.** `runArchiveTierPass` gathers transcripts for the candidates
  (`ids`) only: a tiered pane is re-judged on live facts, since no transcript keep (`monitor-or-loop`) is in
  `TIER_RELEASE` and missing monitor evidence leaves a stamp alone (`pane-archive.ts` `TIER_RELEASE`, l.551).
  The archive reader keeps `ARCHIVE_READER_MAX_ENTRIES` (4,096) parse states, so no pane is evicted between passes
  and re-read from byte 0. release322 re-read ~1,179 tiered transcripts through 512 entries every pass: GBs on main,
  2–3 s stalls every 5 min (`tmp/next191/515-tier-rejudge-io/`). Pins: `pane-archive-host.test.ts` "515" block.
- **514 · tier stamps and the main-lead pick reach the renderer on their own channel.** `setArchiveTier`/`setMainLeads`
  call `broadcastTierChange`, not `broadcastTabChange`: no `tabs:changed`, no row refetch (1,161 rows re-rendered every
  tabs-map subscriber: the dock's worst key). Every tab change also sends that tab's full projection on
  `tabs:tiers-changed` (`shared/tab-tiers.ts`, flushed after the batch by `tab-change-batch.ts`), which is how a wake
  clears a stamp. The leaf, the DB row and the snapshot still carry both (`tab-store-archive.test.ts`, 514 block).
- **488 · bounded polling:** last-message cache retains requested suffixes (8 MiB / 2,048 entries), parses in 2 ms turns;
  diagnostics log only changed evidence (`agent-last-message.ts:232`; `pane-archive-host.ts:233`).
- **335 · leads are tiered too; only the MAIN lead stays** (645: reversed, no lead is tiered: [hidden-vs-asleep.md](hidden-vs-asleep.md)). `mainLeads` = per project, the lead that last did WORK:
  `LeafNode.lastWorkAt` (persisted at archive and on each tier pass) or a tab interaction. Work evidence is
  `pty-manager lastWorkEvidenceAt` only: a human keystroke (not a terminal report), a Claude UserPromptSubmit or
  PostToolUse, a Codex rollout turn seen working. Never any output clock: an archived pane's `lastAgentOutputAt` is its
  archive stamp, and a restore or resize redraw is output at any age (r3).
  Tier-only keeps for every candidate: `live-workers` (spawned panes still live, from `spawnedByPaneId`) and `needs-you`
  (`setNeedsYouSource`, registered in index.ts: worker questions + lead-stage approvals). A side role (Codex pair, Codex
  …reviewer, inspector: `shared/lead-membership isSideRole`, incl. the role kept in `agentIdentity.promotedFrom`) is never
  a lead anywhere. `tabStore.demoteLead` is promoteLead's inverse (back to `promotedFrom`).
**Three reapers, one brain — `agent-gc.evaluatePane`.** The *prune* (`agent-gc-host`) and the *archive*
(`pane-archive`, which maps gc exclusions through `GC_TO_KEEP`) have always consulted it. The *live-agent budget sweep*
(`agent-suspension.pickSuspensionCandidates`, behind `performance.liveAgentBudget` / `idleSuspendMinutes`) did not: it
decided on `lastOutputAt` alone — the keystroke clock. On 21 Sep that is the path that retired a reviewer owing three
rulings and left the lane behind her blocked 2 h 15 m, while the two paths that would have kept her open never fired.
- **257 · the budget has its own archive rules (`ArchiveRules` `'suspend'`).** At 60/60 with ~59 idle, the budget's
  `policy` pass refused 24 of 24: every pane had been opened or typed into within 24 h (`recent-human-input`, which
  counts tab activation). Suspension is resumable, so the budget pass uses the 2 h human window
  (`PRESSURE_HUMAN_INPUT_MS`) and lets `waiting-on-others` yield; every hard keep holds. The picker
  (`suspensionOrder`) skips panes with human input < 2 h (tab stamp included) and, for the background, puts panes that
  output in the last 30 min after quiet ones. A pass that frees nothing logs `[budget] refused <code>=<n> …`.
  r2: all of that is **reclamation only** (`reclaim`: over budget, background ask). Idle-timeout housekeeping and a
  human's ask keep `policy` + plain LRU. r3: under reclaim the archiver runs a round-robin cycle — untried panes
  first, a new cycle once all were tried — so every candidate gets a turn within ceil(N/32) passes (no timer). A
  pane whose human-input or agent-turn stamp changed is untried again. The memory is pruned to live, unarchived
  panes on every archive call and capped at `REFUSAL_MEMORY_CAP` (1024), oldest first — 257b: never an entry for
  a pane in the current offer (eviction must not make a tried pane untried and restart the round-robin).
- **308 · who waits for a slot, and in what order (`pty-manager` budget waiters).** Three tiers (`budgetTier`):
  `human` (revealed / on screen), `spawn` (`create({ demand: 'spawn' })`: `/api/panes` = openClaudePane, and the
  UI's TERMINAL_CREATE for a new agent pane; cleared at its first launch), `background` (queued-input wakes of asleep
  panes, restore, reconciliation). The retry pass reclaims with `{ human, spawn }`; tab-store's reclaimer runs a
  human as `human` demand and a spawn as `spawn` demand (`agent-suspension`): every agent idle 30 min
  (548: `SLOT_WAIT_IDLE_FLOOR_MS`, 10 min, was 30; 669: 5 min, PM ruling 20 Nov, measured 33 of 45 queued pane-minutes servable at 5 min vs 12 at 10; r2: a pane with a pending judge card, its own Needs-you item or a worker's open question or approval is a hard keep under the `slot` rules at any idle age, `decisionHold` in `../pane-archive.ts`), the 2 h human window kept, no `demand` second pass, that owes nothing
  sleeps under the budget's `suspend` rules, every hard keep held — never a debt, never a pane that just answered.
  r2 root cause of "60 busy, 7 using CPU": `agent-gc-host` `isResumable` read only `~/.claude/projects`, so every
  idle agent on another account (most of the fleet) was refused `not-resumable` (18 of 23 offered); it now reads the
  pane's own account's folder, as tab-store `leafResumable` does. Admission reserves a slot for every waiter served first
  (`waitersAhead`: higher tiers, then same tier FIFO by `budgetWaiters` insertion order); a human is held back by
  nobody. A direct wake (queued input calls `triggerDeferredAutoCommand`) can no longer take a slot freed for an older
  waiter. `kill()` drops the pane from the queue and runs the retry at once for any waiter. 642: the memory admission gate holds agent-requested starts first (`budgetHeld.admission`; heavy-runs.md 642); at memory red the sweep logs `[budget] memory red · awake: <reason>=<n> …` (`agent-suspension.ts` `awakeReasons`). `budgetHold(id)` =
  `{ live, budget, tier, position }`; the session keeps `budgetHeld` for `visibleAgentStatus`, whose state is
  `queued` (`availabilityLabel` → "Queued · budget full (60 of 60)"). openClaudePane answers `queued: true` +
  `queuedReason`; 571: queueInput to a held pane parks as `queued for a slot` and goes at start (`queued-panes.md`). **Reveal (r2):** a restore-queued pane the human pulls forward (tab click,
  `setActivePane`, or `tabStore.revealPane` = IPC `tabs.revealPane` from a held map card: `pending`,
  `launch-deferred`, `suspended`) starts as origin=human (`humanRevealedRestores`); an agent activating the tab
  stays background. A live held pane's reveal is `ptyManager.humanReveal(id)` → a human waiter.
- `not-resumable` protects a conversation. A pane with NO conversation id whose agent the liveness sweep saw
  `exited` (`GcSnapshot.neverStarted`) has none, so `resumableOrNothingToLose` lets it go; its closed record carries
  `conversationId: null` and a fresh-launch `resumeCommand` (192: codex self-updated at launch and exited).
- A Claude id pre-assigned at spawn (`--session-id`) and written nowhere (`profileForClaudeSession` null) is NO
  conversation (193): GC `neverStarted` counts it; an account switch restarts such a pane fresh (live only when no
  own turn in this PTY, `agentTurnSeenAt`) instead of failing. Sign-in panes are shells, never promoted by detection,
  closed when sign-in completes; pre-141 agent-style ones are retired at boot (`accounts/legacy-sign-in.ts`).
- `SuspensionRow.obligations` now carries what a pane owes, filled by `tab-store.obligationsBySession` from the same
  `evaluatePane`, filtered to `OWED_CODES`. `undefined` (never gathered) **fails closed** — the sweep suspends nothing
  and warns once per outage. `tabStore.setObligationSource` overrides the lazy `agent-gc-host` import (tests).
- `suspensionOrder` (built on `owesNothing`) is the ONE list both the picker walks and the sweep hands the archiver.
  They diverged once already; share the helper rather than repeating the predicate.
- Deliberately NOT an obligation: `waiting-on-others`. A pane waiting on someone else owes nobody, suspension is
  resumable, queued input wakes it, and role addressing reaches it whatever its session id becomes.
- New exclusions both other paths inherit for free: **`open-lane`** (`laneDebtOf` — only the party the lane is WAITING
  ON, not everyone named on it) and **`unstaged-work`** (`treeIsDirty`, `git status --porcelain`, 55 s cache per cwd,
  asked last like `isResumable`; not-a-repo is clean, a git that cannot run fails closed).
- **265 — `unstaged-work` is the pane's OWN edits** (`pane-own-edits.ts`, read in `gatherGc` → `GcGathered.ownEdits`;
  `treeIsDirty` is only the fallback when a pane is missing from the gather). Own tree (its own cwd ≠ the tab's, no
  other pane there): every dirty file. Otherwise: dirty files its transcript shows it WROTE (Claude Write/Edit/
  MultiEdit/NotebookEdit, Codex apply_patch), in any repo. Shell-only edits are not attributed. Unreadable transcript
  on a dirty tree → fails closed. The refusal names ≤ 5 files. Before 265 one untracked `tmp/` held 221/243 panes.
- **503 — own-edit path resolution yields to main.** `pane-own-edits.ts:pathResolver` shares asynchronous
  parent existence/realpath reads within one gather only, preserving deleted descendants and symlink paths.
  The 200-sibling operation budget drops 400 sync probes to zero, with one async access and realpath;
  evidence: `pane-own-edits.perf.test.ts` (symlink/deleted-parent regression included).
- **265 — restart restore of mid-work agents** (`restore-working.ts`, pure). The quit/heartbeat stamp
  (`restart-resume/launch-generation.ts` `workingPanes`) records panes `working`; restore adds turn-cut
  `activeTurns`, `running` graph nodes and open delegations from a restored lead (`restoreSignals`). They start live
  after the P1 few (scheduler P3), within `liveAgentBudget`, ≤ `RESTORE_WORKING_MAX`; past it asleep, never archived.
  Journal mtime is NOT working evidence: the quit flush rewrites every live journal in the same minute.
- **437 — A RESTART NEVER ARCHIVES** (16 Oct: five lane workers owed by a live PM came back archived: an old
  delegation, a DELIVERED turn or a missed 400 ms signals read cost them their place). `restoreLeafSessions` has no
  archive path: every pane not archived at quit comes back live (the shortlist, then mid-work) or ASLEEP; the
  live-agent budget caps live starts only. r2: asleep has NO terminal (lazyBoot used archive as its no-terminal state:
  that was the bug): the pane stays `restoring` in `restoringPanes` (`suspend: true`, listed `restoringAsleep`,
  agents.list `asleep`), no scheduler task, until `wakeAsleep` opens its PTY and fires its resume: a reveal
  (`revealPane`, tab click, `setActivePane`: human) or a message (`wakeArchivedSession` via pty-manager's archived
  waker: background). A boot opens terminals only for live starts. The archive GC never proposes an asleep pane
  (`GcPane.asleep`), and `archiveLeaf` refuses any non-`manual` archive of one. Same-root duplicates sleep too; waking
  one is refused at spawn by the canonical guard (`assertProviderRootSpawn`) and shows a spawn error. One-time repair
  before the first restore (`restore-archive-repair.ts`, marker `userData/restore-archive-repair-437.json`): `startup`
  archives only (the budget sweep also writes `suspend`), under 7 days, not rotated. r3: the marker is written only
  after `flushConfirmed()` (persist only queues rows); a marker is re-checked each boot and its own panes still stamped
  `startup` from before it are repaired again. A resume (`claude --resume`, `codex resume`) that exits within
  `RESUME_RETRY_MS` (60 s) is relaunched once (`watchAgentLaunch`); a second exit is a launch failure that
  `setResumeExitListener` raises on Needs-you with the exit code from the shim's OSC 133;D. r3: "within 60 s" is judged
  at the 133;D mark's arrival (`lastExitAt`), not at the census that confirms it, which may run up to
  `RESUME_EXIT_CONFIRM_MS` later; with no mark (old shim) it is the census time.
  Tests: `tab-store-archive.test.ts` "437: a restart never archives" (round trip over every kind of pane) and
  "437 r2: asleep without a terminal"; the reviewer's `martin-retry.437` / `martin-wake.437` probes.
- **No ceiling by design — against the BACKGROUND:** an obligation holds a pane open against the watchdog, the governor
  and every wake nobody is looking at. A "held too long, reap anyway" valve is the hard cap wearing a new hat; the
  answer to an agent that never reaches a boundary is `context-caps`' boundary rotation plus the role watchdog.
- **191 — the bounds that exist.** (1) `unstaged-work` on a tree SHARED by several panes stops holding a pane from
  *suspension* after `UNSTAGED_SHARED_SUSPEND_HOLD_MS` (2 h) idle — dirt in a 244-pane repo is not evidence against any
  one pane; close and a sole-owner tree keep the unbounded rule. Measured on the founder's fleet: 13 of 15 live panes idle
  >1 h were held by that one rule. (2) **A human's ask is not the background.** `SuspensionDemand = 'human'` (a pane
  revealed, or on screen per the renderer when it triggers — never the spawn-time `visible: true` default): owing panes
  become the LAST LRU tier instead of a gate (`suspensionOrder`), and the archiver gets a second pass under
  `ArchiveRules 'demand'` that yields debts and soft keeps but never visible/focused/live-state/draft/monitor/keep-alive/
  perma/shell-busy/not-resumable — nor `unstaged-work` a pane OWNS (sole pane on its tree; `demandDirt` also asks for
  it when demand removed the keep that stopped agent-gc asking). Only shared-tree dirt yields to a human. Human waiters in `pty-manager` hold reserved slots so background wakes cannot refill a
  freed slot first. (3) `performance.*` applies live: `settings.watchSettingsFile` + `onPerformancePrefsChange` (wired in
  `index.ts`) re-enforce and nudge the waiters, for both a settings.json edit and the Settings UI. The watcher is an own
  stat poller, not `fs.watchFile`: that one's baseline stat runs after it returns, so an edit landing first was never
  reported (203 flake). Its `ready` resolves after the baseline + a reconcile reload; tests edit after `await ready`.
- **498 renderer notification batching:** the archive-tier stamp loop is one synchronous `batchTabChanges` scope, including main-lead flags (`../pane-archive-host.ts:784`). Nested scopes coalesce by tab ID and flush even after partial failure (`../tab-change-batch.ts:16`); other bulk callers can use `tabStore.batchChanges` (`../tab-store.ts:270`). The renderer fetches affected canonical rows together and publishes once, preserving unchanged domain-order references (`../../../renderer/stores/terminalStore.ts:159`); its queue serializes requests and starts at most one reconciliation per frame (`../../../renderer/stores/tab-change-queue.ts:4`). This batches notifications, not persistence or archive policy decisions.
## 516 · agents sleep when unused (27 Oct)
- **Human input is evidence, not a 24 h wall.** It is a hard keep for `HUMAN_INPUT_HARD_MS` (2 h) in every pass, then
  a keep-score weight that fades to 0 at 24 h (`../pane-archive.ts:298`). A pane whose lanes are all done
  (`lanesDoneFor`, `../agent-gc.ts:155`; closed lanes ride in `GcSnapshot.doneLanes`) and that nobody waits on
  loses it altogether. A draft (`human-input`) is a different keep and always holds.
- **"Evidence not gathered" was the 30 min gather floor.** On screen or active under it, a pane's transcript is not read;
  its keep now says why ("not checked: …"). A live pane whose transcript stays unreadable is judged on its process tree
  after `SCHEDULE_FAILS_TO_FALLBACK` reads over 10 min (`../pane-archive-host.ts:77`); a wakeup inside the agent
  process is invisible to that. The ~175 process-evidence warnings per pass were restored-asleep panes logged per gather
  by release322; 488's change-only logging already silences them.
- **unstaged-work ignores untracked notes** (`trackedDirt`, `../pane-own-edits.ts:265`): untracked files count
  only on a tree the pane owns, never under its top-level tmp/; in a shared tree (a project folder, a cwd shared by
  several panes: `OwnEditsPane.sharedDirs`) only tracked edits the pane wrote hold it.
- **A lead's archive** of a pane it spawned or delegated to, whose lanes are done and that nobody else waits on, runs
  under `ArchiveRules 'lead'` (`leadArchives`, `../pane-archive.ts:365`): soft keeps yield, hard keeps never.
- **Budget sweep:** inside its round-robin window the lowest keep-score sleeps first (`byKeepScore`,
  `../pane-archive-host.ts:529`); each sweep that slept something posts one notice with Undo (`noticeSweep`, `:553`;
  payload `sweepNotice`, `../../../shared/pane-archive.ts:143`; action `archive-sweep-undo:`). Never `quiet` (the renderer
  only records a quiet notice): a 15 s card, `silent` (no sound), no OS banner. It is routed by the attention policy as
  `routine`, admitted by its Undo (`human:undo-automatic`, `../attention-policy-host.ts:76`), so Focus, off-hours and
  the human's routing rules apply; it never takes the `local` exemption for a confirmation of his own click.
- **Wake parity:** every delivery reaches an archived pane through `ptyManager.queueInput` → the archived waker. The
  judge answer used to park as "pane gone"; `replyPaneOf` (`../judge-reply.ts:38`) now includes archived panes.
- **"You typed here" is keystrokes only (516 A).** `humanInputAt` (`../pane-archive.ts:229`) reads the PTY's
  `lastHumanActedAt` (the GC maps it, `../agent-gc-host.ts:301`) and the tab's `lastTypedAt`, which only the keystroke
  path stamps (`markTabInteraction(…, typed)`, `../tab-store.ts:4398`). Opening, activating or focusing a tab stamps
  `lastInteractionAt` only (Recent, restore, "selected"). Measured: BirdBite's finished workers carried a spawn-time
  stamp from release322 (before 480), and `lastHumanInputAt` also counts xterm's focus and cursor replies. The
  suspension picker uses the same clock (`../tab-store.ts:2499`).
- **A turn that ended DELIVERED is finished work (516 B).** `finalReportKind` (`../pane-archive-signals.ts:812`) also
  reads the task form `DELIVERED T-XXXXXX:`; any NOT DELIVERED line in the window makes it `not-delivered`. `delivered`
  (`../pane-archive-host.ts:245`) lifts "you typed here" like `lanesDone` when no keep in `OPEN_WORK`
  (`../pane-archive.ts:360`) says work is owed, lets the lead rule apply, and alone earns the -15 score.
## 548 · idle agents give up their slot (30 Oct)
- The archiver always passed over refusals (`../pane-archive-host.ts` `suspensionPass`). What starved the queue was the offer: release327's log has `requested=4 archived=1 offered=4`, because the picker's 30 min floor and 2 h human window left only panes the archiver keeps.
- While anything waits (`spawn`, or the new `queued` for a background wake the configured budget holds) the floor and the human window are 10 min (`SLOT_WAIT_*`, `../agent-suspension.ts`), oldest idle first, under `ArchiveRules 'slot'` (`suspend` plus `last-used-in-project`). Every other keep holds. `queued` counts every waiting wake; a wake only the memory gate holds stays `background`.
- A lane pins a pane to a slot only in assigned/working/reviewing and within 24 h of its last change, or at any age for a move only its lead or integrator can make (`escalated`, `passed`, `staged`: for a lead that falls asleep BEFORE such a move, `LeadBus` wakes it: `mustWake`, `../lanes/lead-events.ts`) (`laneHoldsSlot`, `../agent-gc.ts`); the same goes for dirt on a pane whose lanes are all past that (`lanesReleaseDirt`). `close` keeps the old rule.
- `idleSuspendMinutes` defaults to 30; a stored 0 stays off. A memory-lowered background pass runs with it at 0, to keep its 5 min floor. Idle means the activity clock, not output (618, [idle-sleep.md](idle-sleep.md)).
- One gather per archive pass (`suspensionPass`), reused from the keep-score's. It was one per `want`-sized batch: 5 at want 1 with 4 refused. A gather walks every pane, archived ones too (`gatherGc`, `../agent-gc-host.ts:113`), ~60 s on the 30 Oct fleet.
- With nothing queued and the fleet within budget, a sweep skips the gather unless a pane is past the idle timer, and then runs at most every 5 min (`sweepCanAct`, `../tab-store.ts`). Skipped sweeps log nothing.
- Health row: `slot-queue` under `terminal-budget` (`slotBlockers`). Regression: `../idle-slots.548.test.ts`, `../pane-archive-host.test.ts` "548".

## 532 item 9 · GC's open-hand-off proof reads the SQLite store (29 Oct)
- On 326 every pane (1,336 of 1,336) was excluded `interactions-unavailable`: GC proved "no hand-off open" from `interactions().list()` (newest 200) plus the pre-499 `agent-interactions.json`, which 499 renamed `.migrated`. The history always read as truncated inside the 72 h horizon, so nothing was suspended and the budget never freed.
- `readInteractionRecords` (`../agent-gc-host.ts:90`) now asks the store's `historySince(since)` (`../agent-interactions.ts:169`): every record sent, changed, closed or reported on inside the horizon (closed/reported ones only if sent within `HISTORY_DEEP_MS`, 30 days, of it), archived history too, with an index on `updated_at`. A failed read falls back to the capped list and fails closed as before. The hand-off waits (434 B) read through the same function. Tests: `agent-gc-host.test.ts` "532", `agent-interactions.history.532.test.ts`.

## 538 + Q2 (358, 4 Dec): queue order, levels, and quit-time restore eligibility
- Q2 order (`orderedBudgetWaiters`, `pty-manager.ts:3269`): the human's requests in the order he made them (r2), then rank = level (urgent 2, normal 1, background 0) + one per 10 min waited, uncapped (`src/shared/slot-priority.ts:37`), then 538's reviewer > founder-ask tie-break, then oldest. The 308 tier now decides only reclaim demand and the memory gate (before Q2 it was the first key: the privacy FAIL wake waited 25 min behind newer spawns). Level (`slotLevelOf`, `:3232`): a BASE (the level a lead set on the pane with `agents.priority`, `pane-slot-levels.ts`; else its open lane's, `lanes/service.ts:299`; else perma/monitor background, `budget-priority-host.ts`; else normal for a spawn or a wake carrying something, background otherwise), raised (never lowered) by what its spawn or a waiting message asked (`bindSlotAsk`, `:3245`: a message's ask leaves with it, delivered or withdrawn; a message to a pane already waiting re-ranks it, Sonnet P1; `dropQueuedStart` clears them). Only a pane proven by its pane token sets a level (`slot-priority-request.ts:24`); unproven calls get 403, the human's path is IPC (Start next). An urgent waiter is foreground reclaim demand like a spawn (`urgentWaiting`, `:3388`) and, for its own slots only, drops the 5 min floor: any idle agent, longest idle first, every keep held (PM ruling 4 Dec; `agent-suspension.ts:176` URGENT_IDLE_FLOOR_MS, `pickSuspensionCandidates`); the archiver gets the floor's offer first and the under-floor one only for what urgent waiters are still short (`tab-store.ts:2946`, review R2), never more than one per urgent waiter over a whole reclaim and its retries, however far over budget (`urgentShortfall`, `pty-manager.ts:3412` spendUrgentFloor, charged only to the waiters that reclaim counted, never a memory- or account-held one (review R4), Q2b); live agents are counted again before the under-floor offer and before each below-floor act, so a slot C1 freed while the sweep awaited stops it (`tab-store.ts:2992` liveNow, `pane-archive-host.ts:903` stillShort, RC 358 Q2c); a normal wake keeps the 5 min floor (548). A pane on screen because an agent activated its tab is no human request (`tab-store.ts:4976`, `:2737`). Proof: `../slot-priority.q2.test.ts`.
- `budget-priority-host.ts:7` reads current reviewer roles, open review assignments (including old unclosed records), and founder asks. Review closure removes interaction priority; the open-review partial index avoids scanning completed history on queue polls (`interaction-database.ts:37`). The existing map availability label shows ordinal position and reason (`src/shared/agent-visible-status.ts:59`); polling preserves queue-only updates (`src/renderer/stores/agentPaneStates.ts:132`).
- `restart-resume/launch-generation.ts:21` persists an explicit `livePanes` list, including an empty list. The host samples non-archived, non-suspended, non-gone agents before teardown (`restart-resume/index.ts:97`). Missing/legacy evidence permits no automatic starts; conversations stay asleep and manually wakeable.
- `tab-store.ts:611` restricts both shortlist and mid-work selection to that list; existing startup caps still apply. Pins, focus and stale graph/delegation records cannot revive a sleeping pane. Automatic Continue has the same eligibility guard (`restart-resume/service.ts:356`); manual Continue retains its existing checks.

## 328: account admission after a budget wait
- A local fresh Claude launch rechecks account admission on queue release and again at the timer/prompt shell-write boundary (`pty-manager.ts:2729`, `pty-manager.ts:2863`, `pty-manager.ts:3154`). A wall preserves the original command/account, prints its reason once per change, and retries automatically; UUID resumes keep their conversation.
- Account-held waiters reserve no live-agent slot and cause no foreground reclamation (`pty-manager.ts:2626`, `pty-manager.ts:2643`, `pty-manager.ts:2684`). Regression: `pty-manager-budget-spawn.308.test.ts`, the `328` cases cover wall changes, recovery, usable-account and resume controls, and both delayed-write paths.

## 571: queued panes and panes with no agent
See [queued-panes.md](queued-panes.md).

## Explicit archive with undelivered history (630)
- A lead may request `agents.archive({ paneIds, keepUndelivered: true, dryRun: false })`; dry-run remains the default. This yields only `pending-messages`, never another keep, and cannot combine with a policy plan or an unstaged-work override (`archive-override.ts:24`). Sender-only withdrawal remains `agents.inbox({ withdraw: interactionId })` (`inbox-withdraw-routes.ts:37`).
- Before releasing the terminal, the mutation saves the full queued bytes, order and receipt ids in `userData/pane-archive/undelivered.jsonl`, flushes the file and directory, and returns its path. Disk failure or an in-flight delivery refuses archive; automatic passes still keep pending messages (`tab-store.ts:2271`, `pane-archive-log.ts:28`, `draft-inbox.ts:763`). The history is inert: it is not a replay queue. Existing delivery teardown settles undelivered receipts; no message is called delivered by archive.
