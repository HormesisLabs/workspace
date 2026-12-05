# The composer state machine (672b)

What an agent's composer (Claude's box, Codex's `›` line) holds, decided from two inputs and the order between them:
the human's KEYS and the agent's REDRAWS of the composer. It replaced the `draftLikely` / `composerTouched` latches,
whose timing guesses failed three review rounds of 672 (stale frame, title-only output, Up recall, a frame parsed late,
timeouts; tmp/next191/672-false-draft-review-r1..r3). Index: [../CLAUDE.md](../CLAUDE.md).

## The rule (r3, PM ruling 26 Nov after review R2): asymmetric safety
Workspace WRITES only on positive proof that the composer is empty. Anything ambiguous means "draft present, don't
write". The question side may relax (nothing is asked when nothing is visible); the write path only gets stricter.
The property test `src/main/services/composer-property.672b.test.ts` checks it: 20,000 seeded sequences of human keys
(every class) with an agent that reads keys late, STALLS mid-batch (r4: a frame of an earlier key while later ones wait),
picks completions, draws coalesced, repeated or stale frames, unrelated turn boundaries and 6-minute idle windows, and a
mirror that parses late. A write (automatic or click) is allowed only if the tracker allows it AND the last-moment
screen check passes; none may happen while the true composer holds text. On r3 (9f3701ed) it fails within 50 seeds; a
one-off 200,000-sequence run passes on r4 (tmp/next191/672b-composer-state/evidence/r4-property-stress-200k.txt).

## r4 (review R3): the last-moment rule, and no release without proof
- Every Workspace write (automatic, the old 5-minute release, Deliver now, "Send my draft first", Claude and Codex)
  re-reads the display immediately before the paste (`composerVetoesWrite`, `src/main/services/pty-manager.ts:4126`).
  Text in the composer vetoes it, whatever the tracker believed; a composer the human touched that is not drawn as the
  agent's own placeholder vetoes it too. A veto answers `held` (`COMPOSER_VETO_REASON`,
  `src/main/services/draft-inbox.ts:398`).
- Nothing unproven is released by time, by a frame, or by a turn boundary (PM r4 (1)–(3)): a frame can show an EARLIER
  key while later keys wait in the agent's input, and a Stop can belong to an earlier turn.
- r5/r6 (reviews R4, R5): every await-then-write path takes ONE fence before its first await and writes only through
  it (`writeFence`, `src/main/services/pty-manager.ts:5027`). It holds the pane's input revision, moved on only by its
  own writes; any other write, a new session or a key since a guarded request, and it writes nothing. Before r5 a key
  typed during the last screen read got the cover line appended to the human's draft; before r6 "Send my draft first"
  pressed Enter on a draft still being edited; before r7 the Trust click did the same.
- r8 (review R7): ENFORCED AT RUNTIME. Every PTY write goes through `ptyWrite` (`src/main/services/pty-write.ts`) and
  needs a write capability or a named exemption. r9 (review R8): a capability is minted per fenced write, bound to its
  session and that session's PTY instance, and revoked when its own section ends (return, throw, first await); only
  PtyManager holds the authority to mint (`issueWriteAuthority`, once). The exemptions (the human's own keys via
  the renderer's keystroke IPC, a terminal reply) are identity objects only PtyManager holds.
- r10 (review R6, Isaac N. item 3): the human-key exemption has ONE entry, the renderer's TERMINAL_WRITE handler, as a
  closure it takes once (`takeHumanKeyInput`); there is no `humanKeys` method a module could call or `.bind`-alias. Pulse's
  Interrupt is a fenced Esc (`sendInterrupt`); terms-accept's `fencedKeys` writes only if the pane's input revision is
  still the one it checked.
- **Threat model (PM ruling, 27 Nov):** the fence protects against ACCIDENTAL unfenced writes by our own code, not against
  code deliberately written to defeat it. Known limits, out of scope (review R6, Isaac N.): subclassing PtyManager to
  capture an exemption, and `writeFence.call` with a fabricated receiver (prototype borrowing). Anything else throws under test and is refused, logged with its stack, in production.
  The AST scan in `pty-manager-write-fence.guard.test.ts` stays as a lint aid; it cannot follow calls (a helper, a
  microtask, an alias passes it). Its call-site rules do hold: only pty-write.ts touches `pty.write`, and no main code
  calls the funnel `ptyManager.write`.
- r5: only keys a dialog takes answer a latched dialog (`DIALOG_KEYS`, `src/main/services/pty-manager.ts:1341`); a paste
  or other text sent while one is latched (Esc, then a paste before Codex's next frame) is the human's composer input.
- The click's answer says whether an Enter was written (`enterWritten`, `src/main/services/pty-manager.ts:4437`).

## Where it lives
- The machine: `ComposerTracker` (`src/main/services/composer-state.ts:192` keys, `:208` redraws, `:226` release, `:251`
  turn boundaries (r4: no-op), `:270` the screen veto, `:302` the hold; the replay `:109`). Pure.
- Keys: `composerKeyOf` (class) and `composerOpsOf` (the edits, `src/main/services/human-input-keys.ts:77`, `:93`).
- Readers: Codex `codexComposerReading` / `codexComposerSignature` / `codexScreenWorking`
  (`src/main/services/codex-delivery-evidence.ts:47`, `:62`, `:79`); Claude `claudeComposerReading` /
  `claudeComposerSignature` (`src/main/services/claude-screen.ts:198`, `:214`). Faint cells (SGR 2) are not ink.
  J4: a box whose rule says rows are hidden (`─── ↑ N more ───`, Claude Code 2.1.330 scrolling a draft taller than its
  box) is a composer too, and never `empty` (`src/main/services/claude-screen.ts:41`, `:71`, `:179`). Rows hidden BELOW (a scroll
  mark on the bottom rule): no Enter, whatever the visible rows or a placeholder show (`:150`).
- Chunk order: `PaneScreen.feed` numbers chunks as received and reports each parse (`src/main/services/claude-screen.ts:292`).
- pty-manager: `attachComposer` (`src/main/services/pty-manager.ts:4086`; `draftLikely` is a read-only view), `screenOf`
  (`:4106`), the screen veto (`:4126`), `ownWriteStarts` (`:4150`), `composerHold` (`:4157`), `confirmSubmit` (`:4384`),
  `deliverFromInbox` (`:4437`), `writeFence` (`:5027`), `DIALOG_KEYS` (`:1341`).

## Proof, half 1: the keys are replayed
From the anchor (the last moment the composer was known empty: `clean`), every key's EDITS are replayed on an abstract
composer: typed characters (a paste counts its characters), Backspace, Ctrl-U, Ctrl-C (a clear only when the agent is
idle), cursor moves, recalls, Enter, Esc, unknown. The keys PROVE it empty only when the replay ends empty:
- typed characters add; Backspace removes one only with the cursor at the end of a single line;
- Ctrl-U clears a single line with the cursor at its end; an idle Ctrl-C clears everything;
- r4: a plain Enter SENDS the whole composer (Claude queues it while working, Codex steers): empty again, whatever was
  in it, unless a popup may be open (the typed text ends in `@token`, `/token` or `\`, or a Backspace, cursor move or
  recall after such a character may reopen one: then it picks, and text of unknown length stays) or it follows an Esc
  (Codex's backtrack brings a message back);
- a cursor move (Left, Home, Ctrl-A), a recall (Up, Down, Tab, Right, End, Ctrl-E: they can bring text nobody typed),
  a newline (Ctrl-U then clears one line) and any unknown sequence make it UNPROVEN;
- Delete, Ctrl-K, Ctrl-W, PgUp/PgDn, F-keys, a mid-turn Ctrl-C add nothing and are not counted as removing anything.
Keys answering a dialog or a prompt go to that screen and never reach the machine.

## Proof, half 2: the screen
A redraw is a chunk RECEIVED after the last key whose parse changes the composer's position-free signature (rows +
cursor relative to the composer). Its reading is 'empty' ONLY on the provider's faint placeholder with the cursor at
column 2 (a blank box is no proof: typed spaces with the cursor moved home look the same, review R2 #2), 'text' on ink,
null otherwise. A frame shows what IS visible, never which keys it reflects (a frame can lag any number of keys, review
R2 #1), so a redraw alone never proves a key's text gone.

## Release (only these make it `clean`)
- Keys prove it empty AND the screen reads empty twice: an empty redraw after the last key (or, with no redraw, the keys
  settled 1.5 s) and a second empty reading of a caught-up mirror `COMPOSER_SETTLE_MS` later. An Esc stays armed across it.
- Workspace's own submitted delivery; the login guard clearing the line.
- Nothing else. r4 removed the turn-boundary release (a Stop 300 ms after an Enter) and the 5-minute idle release.

## Holds
- clean: none (Workspace may type).
- Keys prove it empty, not yet seen empty twice: `quiet`. On Claude/Codex panes it is PAUSED (no automatic countdown
  write, `COMPOSER_SETTLING_HOLD`, `src/main/services/draft-inbox.ts:403`); the human's click may send it (after the
  screen check).
- Unproven and nothing visible (an empty composer on screen, or only recalls unanswered): `blocked`. Paused, nothing
  asked, a click never types (`RECALL_UNSEEN_HOLD`, `src/main/services/draft-inbox.ts:396`); the human's send or an idle
  Ctrl-C ends it.
- Text visible, or typed text no redraw has answered: `draft`, the question ("Send my draft first / Keep my draft").
- A working Codex asks nothing: the hook/rollout says working, or the screen shows its live `• Working (… • esc to
  interrupt)` line within 30 rows above the cursor (`codexScreenWorking`, r3: from the cursor, so a draft with a blank
  line is covered, review R2 #3). Text or unproven keys make it `CODEX_WORKING_DRAFT_HOLD` with `draftQuiet`: the click
  is held (`src/main/services/draft-inbox.ts:1346`). The question, if any, comes when the turn ends.

## Measured screens
- Codex 0.166 and 0.172 (tmp/next191/672b-composer-state/probe/midturn-run2; replay fixture
  `src/main/services/__fixtures__/codex-0172-midturn.jsonl`):
  - An empty composer shows `› ` and a FAINT placeholder, with the cursor at column 2, both idle and mid-turn.
  - The footer sits one blank row below. It is not faint, and its path wraps onto two rows.
  - Typing mid-turn changes the footer hint to `tab to queue message`. Enter mid-turn steers; Up recalls the last prompt.
  - Transcript prompts also start with `› ` but sit above a blank row.
- Claude 2.1.329 draws faint text in an empty box, with the cursor at column 2: `Try "…"`, `Press up to edit queued
  messages`, `Nothing obvious to suggest yet.` (tmp/next191/672-false-draft-and-messaging-standard/probe/run2).
- Codex probes start with `-c check_for_update_on_startup=false` and never type into a screen they have not recognised
  (tmp/next191/672b-composer-state/INCIDENT-codex-upgrade.md).

## Claude's cursor on its own faint text (730)
- Claude 2.1.333 draws its cursor as an INVERSE cell, and on its own faint text that cell is the text's first letter, not faint: the sign-in stop's composer is `❯\xa0\x1b[7mO\x1b[27m\x1b[2mnce fixed, resend your message` (measured, `../__fixtures__/claude-2.1.333-login-stop.bin`). `inkOfRow` (`../claude-screen.ts`) blanks an inverse cell at the cursor column when the next drawn cell is faint and not blank. Typed text is never faint, so a letter a human typed under the cursor (Home on typed text, or one letter alone) stays ink. Before 730 the stop read `text`, and every stopped pane read as holding a draft (`getMoveSnapshot`). Tests: `../claude-screen.730.test.ts`, `../login-stop-move.730.test.ts`.
