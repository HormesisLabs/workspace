# Codex start recovery (445)

Moved verbatim from `src/main/services/CLAUDE.md` lines 237–263 at fd43565d (476). Index: [../CLAUDE.md](../CLAUDE.md).

## Codex start recovery (445, 20 Oct)
Workspace adds `-c check_for_update_on_startup=false` to direct Codex launch commands, including quoted executable paths. A visible update menu holds queued input and reports `needs: codex-update` to its spawner. A fresh Codex spawn waits up to 20 seconds for the first screen and reports `setupPending` if startup is still unresolved. The existing dialog watch reports later transitions (`src/shared/codex.ts`, `pty-manager.ts` method `waitForCodexStartupScreen`, `agent-setup-need.ts`, `api-panes-isolation.435.test.ts`).

561b: a banner still up 90 seconds after launch raises one Needs-you item and one log line with the last eight visible, redacted screen lines. It clears on readiness, exit, kill or relaunch. No guessed credits prompt and no automatic answer; queued messages and readiness failures report the first visible line. The original 2 Nov pane's screen was not retained, so the fake-PTY regression tests a made-up screen (`pty-manager.ts:3076`; `codex-start-screen.ts:4`; `codex-start-failed.ts:23`; `pty-manager-codex-start.445.test.ts`, `561b`).

Codex 0.159.2 takes the terminal before its start is done ("loading" / "Resuming session…"; a draft typed meanwhile shows
"Waiting for startup"), and only then sets the terminal title and draws the model footer. The start can fail ~16 s in
("Error: account/read failed during TUI bootstrap … workspace routing discovery timed out") and Codex exits, printing
"Unsent draft:" with what was typed meanwhile (rig evidence: tmp/next191/445-codex-resume/). PM rulings:
- **Relaunch** (pty-manager `watchAgentLaunch` → `codexStartExited`): a Codex launch, fresh or resume, that exits before
  its first turn (a turn hook) within `CODEX_START_WATCH_MS` is relaunched with the same line after
  `CODEX_RELAUNCH_BACKOFF_MS` (3 s, then 10 s), only while no human key came since the line was queued
  (`launchOriginAt`) and a fresh census shows the shell holding the terminal. Then `setCodexStartFailedListener` →
  `codex-start-failed.ts` raises ONE row "Codex could not start: <Codex's error line>" with Relaunch
  (`relaunchAgent`). 437's once-only relaunch and its resume row stay Claude's.
- **Ready** (`codexStarting`, from `codex-boot.ts` reading each chunk): nothing is typed while Codex's banner is up
  with no title, hook or dialog since. Time alone never makes it ready (review r1): a brief held past its wait fails
  "Codex has not finished starting". A Codex that never draws the banner is typed into as before. A parked brief
  waits through the relaunches (`codexRelaunchMayCome`). Relaunch from the row refuses if the human typed during its
  census (the line starts with Ctrl-U).
- **Taken** = Codex's own evidence: its rollout (the receipt) or its UserPromptSubmit hook (`codexPromptHookAt`),
  never the screen. A typed brief Codex dropped as "Unsent draft" while its launch is being relaunched is typed once
  more into the relaunched Codex, in place (`codexRedelivery`; it holds the submit chain, so it never re-parks).
  The launch watch reads ownership only until ready (after it, its residency census alone sees an exit), so the
  foreground memo the brief paths read expires as before 445.
- **One window, one answer (517, 28 Oct):** the rollout confirm and the hook timer race over the same
  `CODEX_SUBMIT_CONFIRM_MS`. When the timer wins, the confirm's own answer still decides before any retry Enter
  (`src/main/services/pty-manager.ts:4202`). What a Codex watch has read belongs to the watch, not to one confirm call,
  and its reads are chained (`src/main/services/agent-receipt.ts:196`). Before, an abandoned confirm took the retry
  Enter's receipt off the shared offset, so the next confirm never saw it: typed:true submitted:false on a brief Codex
  had taken (258 'first', ~1 in 25 at load 46). `watchClaudeTranscript` keeps per-call state too; no caller overlaps
  its confirms today.
- **No id** (tab-store `spawnLeafPty`): a Codex pane with no recorded conversation comes back on Codex's own picker,
  `codex resume` (no id; filtered to its cwd), with a notice; never a silent fresh `codex`. An id whose rollout is gone
  still starts fresh (no `--last`).
- **Release check:** `scripts/codex-start-check.mjs` (founder-build gate after the delivery soak; `--no-codex-check`). A
  wake by message passes only if THAT message is answered; its own resends are diagnostic.
- The release check uses the secondary app's live pane classification for both simulated Enter and startup readiness. It answers a `codex-restricted` dialog once per PTY session and dialog opening time. The classifier recognizes both the 0.166 “esc quit” and 0.172 “esc back” footers (`scripts/codex-start-check.mjs`, `classifiedPane`; `src/main/services/agent-dialogs.577.test.ts`).
Tests: `pty-manager-codex-start.445`, `hana-readiness.445`, `agent-receipt` and `pty-manager-launch.258` (517), `codex-start-failed.445`, tab-store (no-id picker), `scripts/codex-start-check.test.mjs`.

## First typed brief (540, 29 Oct)
A fresh pane has no ended turn. If its initial Enter was withheld after typing, item 8 must also accept the first prompt: positive boot readiness, a fresh launch, and no observed hook or rollout turn. The turn-observed latch survives evidence-cache expiry; synthetic working from our own paste does not set it (`pty-manager.ts:1654`, `pty-manager.ts:3547`). Unchanged input revision, human-action stamp, matching owned text, no dialog, foreground ownership and a three-second settle remain required (`codex-own-brief.ts:76`). The durable receipt is checked synchronously after the final foreground await, immediately before the once-only Enter; missing or unreadable receipts fail closed (`pty-manager.ts:3547`, `codex-inbox-host.ts:34`, `agent-interactions.ts:79`).

The regression reproduces a dialog appearing after the ready pane receives its paste, withholding Enter, then clearing without a prior turn (`pty-manager-own-brief.532.test.ts:224`). This demonstrates the recovery deadlock, not the exact live trigger. The original startup gate still holds typing during the loading banner; a typed-but-unsent result alone does not prove that gate was bypassed (`pty-manager-codex-start.445.test.ts`).

## A start screen retired on display evidence (release348 run 5, 27 Nov)
An Enter that lands soon after Codex draws a start screen can be followed by Codex drawing that screen once more before its idle composer. DialogWatch's close test reads all text since the key, so the second draw keeps it matching and the screen stays latched for good (run 5, pane C: every brief parked "click"). `retireCodexStartScreenOnDisplay` (`src/main/services/pty-manager.ts:1750`) retires a latched trust, restricted, hooks or update screen only when the caught-up mirror shows no dialog, not one piece of any Codex start screen (`codexStartScreenTrace`, `src/main/services/codex-start-screens.ts`: a partial redraw of a live modal reads as no dialog to `detectAgentDialog`, which needs whole signatures; reviews Oscar Z. and Nora Z.), and Codex's idle composer (`codexStartupComposerShown`, which also reads 0.172's "← for agents" footer) at two readings 2 s apart. A behind or missing mirror, a sign-in (also one pending) and a terms screen never retire. It runs from `inboxQuickHold` and `kickStateProbes` and types nothing. Test: `pty-manager-codex-start-retire.348.test.ts`, on C's own bytes.

The start-screen table is derived, not picked: every non-blank line of every recorded start screen (each `CODEX_*` export of `agent-dialogs.fixtures.ts`, and pane C's bytes), drawn wide, with path-like words dropped and keyed by `visibleText`. Keys shorter than 4 are dropped, and so is any key that also occurs on Codex's idle composer screen. `codex-start-screens.348.test.ts` re-derives the table and fails, printing the literal to paste, when the recordings change; a new recording can't be forgotten. A display line holds when its key is part of a recorded screen's text (a whole line, a piece of one, or a reflow) or contains a recorded line. The hand-picked pieces and numbered option rows still hold too. This deliberately over-holds: an over-hold only keeps a latch that Codex's report, a hook or the human will end, while an under-hold pastes a brief onto a live modal.

## The human-prompt wait and stale start screens (715, 27 Nov)
- **The wait.** Every human Enter in a Codex pane latches `codexHumanPendingAt`: "waiting for the submitted human prompt to start". It also latches on popups, empty lines and screens Workspace doesn't know. Before 715 only the UserPromptSubmit hook or a rollout read ended it, and the rollout read needs the pane's conversation id.
  - It now also ends on Codex's own idle display: its faint placeholder at column 2, no working line, no dialog, the mirror caught up. That reading has to hold twice, 2 s apart, at least 30 s after the Enter (`codexIdleProof`, `src/main/services/codex-human-pending.ts:35`).
  - pty-manager asks for it on every inbox pump and sweep (`src/main/services/pty-manager.ts:1415`) and on the state probes (`:6441`). An Enter that answers a recognised start screen latches nothing.
- **The chip.** The wait is no countdown: `describe()` marks it paused (`src/main/services/draft-inbox.ts:873`). Before, it showed "delivers in 4:59", which could never run and reset on every hover.
- **A start screen painted over.** Codex sometimes repaints its idle composer over a trust, restricted, hooks or update screen with no key and no hook. 715's own retirement of that latch was folded, at the 349 rebase, into release348's `retireCodexStartScreenOnDisplay` (`src/main/services/pty-manager.ts:1750`, section above), which covers the same case and more (no piece of any start screen on the display). This types nothing; writes still need 672b's proof (`composer-state.md`).
- **Conversation-id capture.** A sibling on a start screen has begun no conversation, so it no longer defers a guess in its folder (`src/main/services/tab-store.ts:3081`, via `codexOnStartScreen`, `src/main/services/pty-manager.ts:1854`). Before 715, three Restock panes sat on Codex 0.172's trust screen on founder.344 for a day and deferred every guess there, Grace Y.'s included.
- Measurements, the real 0.172 trust bytes (`src/main/services/__fixtures__/codex-0172-trust-start.json`) and the RED runs: tmp/next191/715-codex-stuck/.
