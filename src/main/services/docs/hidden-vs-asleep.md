# Asleep vs hidden: who the Archived tier may take, and the wake grace (645, 17 Nov)
Index: [../CLAUDE.md](../CLAUDE.md). The reapers: [reapers-and-budget.md](reapers-and-budget.md). Idle clocks: [idle-sleep.md](idle-sleep.md).

## Two different acts
- **Asleep** (`leaf.archived`, any reason): no PTY, no process, messages kept; a click, search or message wakes it.
  The sidebar keeps it in its group with the moon; the map draws a lead as a card and folds other sleepers into
  "+N asleep" (`../../../renderer/views/home/fold-rule.ts` `asleepStaysVisible`).
- **Hidden** (`leaf.archived.archivedTierAt`, the Archived tier): off the map, filed in the sidebar's Archived section
  (`../../../renderer/lib/pane-archive.ts` `inArchivedSection`). Only `runArchiveTierPass` stamps it, 24 h after a
  pane fell asleep (`../pane-archive-host.ts`). Every sleep path (idle timer, budget, slot, memory red, lanes, agents)
  only puts panes to sleep; the hiding is always this one pass, a day later.
- Measured on release338 (tmp/next191/645-hidden-agents/FINDINGS.md): of the panes the founder named, the hidden
  ones were all stamped by the tier; Will G. and Omar G. (2) were asleep but shown (main leads).

## The tier never takes (645, reverses 335's "unused leads archived")
- `tierProtection` (`../pane-archive.ts:667`), added to `planArchiveTier`'s keeps (`../pane-archive.ts:749`):
  every lead (`isTierLead`: Lead group, lead-like role, fleet chief, never a side role), a permanent agent of any
  lifecycle (`sig.perma`), the reviewer, cross-model reviewer or integrator of an OPEN lane (`snap.gc.lanes`;
  `GcLane.additionalReviewerPaneId`), a pane a decision waits on (`sig.decisionPending`), and (r2) a pane the human
  pinned on Home (`sig.mapPinned`, keep `pinned`, `../pane-archive.ts:681`).
- A lead or perma pane the human archived by hand (`manual`, `byHand`) may still be tiered: his act outranks the role
  (335 r6). Work keeps (lane, card, needs-you, live workers) hold whoever archived it.
- `lane-party` is in `TIER_RELEASE`, so a pane already hidden for one of these comes back out on the next pass, still
  asleep. An unreadable lane store adds no `lane-party` (the policy's `lanes-unavailable` holds candidates, and is
  not a release keep: no flapping, 335 r2 F2).
- Decisions: `setDecisionSource` (`../pane-archive-host.ts:229`), registered in `../../index.ts:1023`: pending judge
  cards' `provenance.paneId` + `founderAsks()` session ids, read ONCE per snapshot (the judge store is on disk and the
  tier re-judges every tiered pane each pass).
- r2 (review): Home's pins are renderer localStorage only ("Keep visible" = `home-pinned-agents`; the Inspector's pin or
  lock on an agent card = `pane:<id>` in `PINS_KEY`). `../../../renderer/views/home/map-pins-report.ts:12` unions them;
  App starts the report and HomeActivityMap re-sends on a "Keep visible" change; IPC `tabs:map-pinned-panes`
  (`../../ipc/handlers.ts:373`) → `setMapPinnedPanes` (`../pane-archive-host.ts:249`). A pin keeps a pane out of the
  tier only: it may still sleep (`GcPane.pinned` stays false, so a pin holds no live slot).
- r2 (review): unverifiable visibility hides nothing new. Pins not reported yet this run, or a throwing decision source,
  set `snapshot.visibilityUnverified` (`../pane-archive-host.ts:328`), and every candidate is kept with
  `visibility-unverified` (`../pane-archive.ts:751`). It is not in `TIER_RELEASE`, so nothing flips out and back.
- The main-lead pick (`mainLeads`, `setMainLeads`) is unchanged; it still decides which lead the map draws first.

## The wake grace (`WAKE_GRACE_MS`, 15 min, `../pane-archive.ts:58`)
- Measured: BirdBite's standing Codex reviewer (e3f8be45) was archived 10–30 s after each of its lane verdicts by the
  lanes host's `archiveFinishedReviewers` (logged `(api)`), then woken by the next delivery: 7 cycles 16–17 Nov.
- `tabStore.noteWoke` stamps every successful `unarchiveLeaf` and `wakeAsleep` (`../tab-store.ts:2320`);
  `tabStore.wokeAt(paneId)` reads it (in memory; a restart never archives, 437). The signal is `ArchiveSignals.wokeAt`
  (`../pane-archive-host.ts:279`).
- `evaluateAgentForArchive` adds `recent-wake` (`../pane-archive.ts:449`) for a live pane woken under the grace when
  `wakeGraceHolds` (`../pane-archive.ts:218`): rules `policy`, `suspend`, `slot`, or `agent` with no caller (the lanes'
  finished reviewer, `stale-run-cleanup`). Not held: the human, an agent naming the pane, a lead closing its worker,
  `demand` (a human waiting for a slot), and memory pressure (`wakeYields`: the sweep's memory-lowered budget,
  `../tab-store.ts:2725` → `../pane-archive-host.ts:594`; a memory-triggered `doPass`).
- The lanes host checks the grace before gathering (`../lanes/host.ts:289`): its ticker runs every 30 s.

## Every automatic archive says who and under which rules
- `checkAndArchiveIn` logs `[archive] <pane> "<title>" slept by <source> (<rules> rules): …; set aside: <codes>`
  (`archiveLogLine`, `../pane-archive-host.ts:480`), and the journal event carries `source`, `rules`, `yielded`.
  Sources: `idle-timer`, `pressure`, `budget`, `lane-reviewer`, `graph-cleanup`, `preview`, `human`, `agent`.
  The leaf's `ArchiveReason` is unchanged (persisted; `api` still covers every archive by id).
- The tier names what it hid and showed again, at most `TIER_LOG_NAMES` (12) per line (`../pane-archive-host.ts:930`);
  its `archive-tier` events carry `passed` (`tierChecksPassed`).
- Tests: `../pane-archive-tier.645.test.ts` (release338 shape), `../pane-archive-host.test.ts` "645",
  `../../../renderer/views/home/map-pins-report.645.test.ts`,
  `../tab-store-archive.test.ts` "645"; 319/335 tier tests updated where they asserted a stale lead is hidden.

## On screen = the renderer's word (647, 17 Nov)
- A session is born `visible: true` for output batching only. Every reaper reads `onScreen` (`../pty-manager.ts:876`:
  reported AND visible) through `getSuspensionSnapshot` and `getSessionRuntime`: GC `visible`, suspension, slot holds,
  the archive recheck (`tabStore.archiveLeaf`), monitors and shells in the archive gather.
- Why: a hidden or occluded window runs no animation frame, so the renderer applies no tab change
  (`../../../renderer/stores/tab-change-queue.ts:20`) and a pane woken or spawned meanwhile mounts no terminal to
  report. Read raw, the default kept such a pane "on screen" until the window came back, and red memory could not park
  it. Soak L (339, founder flags): the rig's opacity-0 window went hidden seconds before L's wake; L read `visible` for
  240 s. Measured with `tmp/next191/647-founder-mode-blocked-visible/scripts/probe-renderer.mjs`.
- Main's active tab (`focused-tab`, `tabStore.getLandingTabs`) still keeps the human's own tab with no report.
- Test: `../on-screen-report.647.test.ts`.

## Critical memory: idle panes on screen sleep in place (653, 18 Nov)
- Measured (founder main.log, 06:40–06:49 local = 04:40Z): memory CRITICAL, live=30, the memory target 22; the budget
  offered only the 4 idle panes off screen, all refused (live-state, monitor, keep-alive, focused-tab, pending-messages).
  The picker never offers a pane on screen, and agents.prune refused every one as `visible`, so BirdBite's lead closed 8.
- **When:** `memoryCriticalNow` (`../memory-budget.ts:59`): the governor's agent admission holds say critical pressure or
  642's recovery window. Plain red (swap/RAM, no critical sample) leaves the screen alone. Read live by the sweep
  (`../tab-store.ts:2689`), by each prune dry run and act (`../agent-gc-host.ts:615`, `../agent-gc.ts:840`), and again at
  the mutation: `archiveLeaf` lets a `suspend` past the focus/visible recheck only with `memoryCritical` AND critical now
  (`../tab-store.ts:2270`).
- **Picker** (`../agent-suspension.ts:169`): only a BACKGROUND reclaim (never a slot waiter or a human ask, never the idle
  timer) offers panes on screen; the human's keys hold 2 min (`MEMORY_CRITICAL_HUMAN_INPUT_MS`); `screenLast`
  (`../agent-suspension.ts:179`) puts every off-screen pane first and the focused pane (`tabStore.focusedPaneSessionId`,
  `../tab-store.ts:1423`) last. The archiver re-applies that order after its keep-score sort (`../pane-archive-host.ts:629`).
- **Archive rules `memory`** (`../pane-archive.ts:197`): `suspend` plus `visible`, `focused-tab`, `last-used-in-project`;
  `recent-human-input` yields after 2 min. agent-gc judges the pane as if off screen (`../pane-archive.ts:456`), so its own
  dirt and resumability are still asked. r2 (review): `criticalHold` (`../pane-archive.ts:437`) is a hard keep at
  critical memory, on screen or off: a lead (`lead`), a pending judge card or Needs-you item or a worker's question
  waiting on it (`needs-you`). Plain red (`suspend`) is unchanged: an idle lead off screen may still sleep there. With
  the cards unreadable (`cardsUnverified`, `../pane-archive-host.ts:330`) nothing widens: other panes are judged under
  `suspend` (`criticalExempt` on the evaluation and the log).
- **Holds as everywhere:** working/asking, a draft, monitor or loop, keep-alive, perma, undelivered messages (also refused
  at the mutation), owed work, not resumable. The pane stays in its place as the asleep placeholder.
- **Wake:** a click, a message, or (renderer) a typed key: `PaneArchived` takes focus only when it replaces the pane the
  human was in and focus fell to the page (`../../../renderer/components/terminal/PaneArchived.tsx:58`); `isWakeKey`
  (`../../../renderer/components/terminal/PaneArchived.tsx:8`) is a printable key or Enter, never Cmd/Ctrl/Alt.
- **Log:** each sleep's line names the rules, what was set aside, "on screen: asleep in place", and `why: critical memory:
  <holds>` (`archiveLogLine`, `../pane-archive-host.ts:483`); the journal event carries `why` and `criticalExempt`. A
  sweep that offers a pane on screen logs `[budget] critical memory: <n> idle agent(s) on screen offered too, … : <holds>`.
- **agents.prune** suspend at critical: no `visible` exclusion (`../agent-gc.ts:576`), keeps read under `memory`, the
  dry run's `summary` starts with `CRITICAL_PRUNE_RULE` (`../agent-gc-host.ts:571`) and carries `memoryCritical {why,
  rule}`; candidates off screen first, the focused pane last. r2: `executePrune` ACTS in that order too, whatever order
  the caller listed (`GcHost.screenOf`, read live; `../agent-gc.ts:797`). `close` is never widened.
- Tests: `../memory-critical-sleep.653.test.ts` (founder shape), `../pane-archive-host.test.ts` "653",
  `../tab-store-archive.test.ts` "653", `../agent-gc-host.test.ts` "653",
  `../../../renderer/components/terminal/PaneArchived.test.tsx` "653".

## Only real leads are protected; the tier waits a week (674, 20 Nov)
- `isTierLead` (`../pane-archive.ts:737`) is the one lead rule (`../../../shared/lead-membership.ts`) with the pane's creator (`ArchiveSignals.creator`, set for every pane in `baseSignals`, `../pane-archive-host.ts:276`; `spawnedByPaneId` there stays live-only for 516), a fleet chief, or a pane the human filed under any never-retire lead group. A lead group or a lead-like automatic label alone no longer protects: BirdBite's 20 Lead-group helpers were never hidden, so Home drew them as leads. The sleep pass's keep score (`+ lead role`, `../pane-archive.ts:334`) is unchanged.
- `ARCHIVE_TIER_HOURS_DEFAULT` is 7 days (`../settings.ts:634`): a day to a week asleep is the project's "+N asleep" place (Home ☾, sidebar Asleep row); a value the human set is kept.
- Proof: `../pane-archive-tier.674.test.ts` (base: 1 of BirdBite's 15 helpers asleep past a week hidden).
- r2 (review): a context-cap successor inherits its predecessor's creator (`../context-caps/successor-origin.ts`), so a lead the human filed under Lead stays his after a rotation; routing (`routingLeadMembership`) also counts a helper the regroup moved out of Lead (`LeafNode.leftLeadAt`, `../tab-store.ts` `setTabGroup`), so Daniel X. (2) keeps Nora's notes.

## The budget never sleeps a lead with work open (686, 23 Nov)
- His log, 09:37:15 local: the PM was "slept by budget (slot rules) … set aside: waiting-on-others, recent-human-input". It had asked him for a go-ahead 11 min earlier. Under `slot`, typing holds only 10 min (548), and nothing kept a lead outside critical memory.
- 724 (replaces 686's `leadWorkHold`): the budget never sleeps a lead to make room, idle or not (`src/main/services/pane-archive.ts:489`: Lead group, lead/coordinator role, restore rule), on `slot`, `suspend` and both passes of a human's ask (`ArchiveOptions.makingRoom`), which is judged over the whole offer. The same passes also keep open lanes, founder asks, waiting on others and 30 min after a wake or restart (`src/main/services/pane-archive.ts:516`). With nobody eligible the queued agent waits. The governor's memory pass (`runArchivePass('memory')`) keeps leads too; a human's ask is told memory red, so the wake grace yields to it. The human's own archive is unchanged.
- r2: a lane in flight (`assigned`, `working`, `delivered`, `reviewing`, `failed`) naming it as lead or integrator counts as work open (agent-gc gives the lane keep only to whoever owes the next move).
- Tests: `../pane-archive-lead-budget.686.test.ts` (base: 4 of 8 fail), `../accounts/switch-move-safety.686r2.test.ts` "#5".

- 724b: the planner (PTY-exhaustion and timer passes) takes every eligible non-lead before any lead, before its limit (`src/main/services/pane-archive.ts:764`); a lead goes only when nothing else is left. Red memory never parks a stopped lead (`parkStoppedAgents`). Once a waiter's pass hits the no-progress hold it is not re-read for 15 s unless a row changes (`SUSPENSION_REFUSED_BACKOFF_MS`).
- 724b (founder, 30 Nov): the idle timer's rules (`policy`) keep a lead that is coordinating (`src/main/services/pane-archive.ts:527`: live or queued workers, an open hand-off, an open lane, its own card or question). Only a lead with nothing in flight may sleep there.
- 724b r3 (Codex review): a spawned worker counts by its agent's state, never by being listed (`liveOrQueued`, `src/main/services/pane-archive.ts:520`): an agent that exited to its shell (`gone`), an asleep or an archived one is not live; one waiting for a slot is (`ArchiveSignals.queued`, from `budgetHold` or an awake restore). A hand-off it sent holds it, until it is closed, while its target is live (awake with its agent up, at any prompt state, a progress reply or not) or queued; and while the target is asleep, archived, exited or missing, until a DELIVERED reply (a failed one never arrived) (`handoffInFlight`, `src/main/services/agent-gc.ts:358`); the lead's own later output answers nothing there. A closed hand-off, or one older than 72 h, holds nobody.
- 724c (release354 scenario U, `tmp/next191/release354/hand-checks/out-U`): a reply that only says the work goes on is no answer. w1's turn ended on "ACK w1, waiting.", which went up to l1 as a delivered automatic reply; the human then slept w1, and the 30 min budget sweep slept l1 ("every other keep checked and clear"). The live snapshot did carry the hand-off: the ACK read as the answer. `workGoesOn` (`src/shared/answer-line.ts:81`: an ACK or a NOT DELIVERED in flight, and no line that ends the task) is read once per reply when the gather maps it (`GcInteraction.goesOn`, `src/main/services/agent-gc-host.ts:70`); `handoffInFlight` skips such replies. A reply with no answer line at all still counts as the answer (724b r3, unchanged). The ledger's own open set (`openHandoffs`, `src/shared/delegation-close.ts:59`) still counts any delivered reply as replied. Test: `../pane-archive-owed.724c.test.ts` (the real gather, live snapshot and budget sweep; base: 2 of 6 fail).
- 733 (Codex RC355 required 3, Opus F2): one reading of "still owed", `src/shared/handoff-owed.ts` (`answersHandoff`, `owedHandoffs`), read by GC (`src/main/services/agent-gc.ts:369`), Home's fold (`src/renderer/views/AgentInteractions.tsx:168`), the sidebar's never-fold set (`src/renderer/stores/never-fold.ts:63`) and the lead's waits (`src/shared/handoff-wait.ts`). Home's ledger holds only the newest 200 receipts (about 7 h on the founder's data; 12 of his 21 owed hand-offs were older), so main also serves the owed ends over GC's 72 h (`owedHandoffEndsFor`, `src/main/services/handoff-waits-host.ts:46`, IPC `agents:owed-handoff-ends`); Home folds nothing until it answered once. `openHandoffs` (414's close engine, Work's rows) is unchanged. Parity test: `../agent-gc.owed-parity.733.test.ts`.
- 724b r3: only a real human ask relaunches a moved agent at the human tier (`moveAgentToAccount({ human })`, `src/main/services/accounts/switch-host.ts:176`): the pane menu, a notice or Undo he clicked, his queued move, or an agent's he approved on its card (`src/main/services/accounts/move-when-idle-host.ts:216`). An agent's own move with no card waits behind spawns.
