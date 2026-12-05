# Judge cards (J1) — taste decisions brought to the founder

Tests and code review can't judge taste. A judge card is an **interactive surface** addressed to the human: artifacts, one question, a few choices. Proposal: BirdBite `tmp/prod-daily-report-20260915/JUDGE_CARD_PROPOSAL.md` §3 J1; surface model: `docs/PLAN-PERMA-AGENTS.md` "agent surfaces".

## Map

| Piece | File | Notes |
|---|---|---|
| Contract (types, validation, `[judge]` line, gate status) | `src/shared/judge.ts` | Pure; shared by main, renderer, MCP. |
| Store | `src/main/services/judge-store.ts` | `userData/judge-cards.json` (atomic write) + `userData/judge/<cardId>/` snapshots. **Nothing is deleted.** |
| Artifact fence (R3) | `src/main/services/judge-artifact-policy.ts` | Real path under the project / cwd / git top level; no exec bit; credential deny list; size cap. Inside userData only the token-proven pane's registered worker tree (its leaf's `isolation.tree`, never its cwd) and that pane's `userData/judge-assets/<projectId>/` (made by `callerScope`, `src/main/services/agent-provenance.ts:74`); no hard links there (520, `src/main/services/judge-artifact-policy.ts:63`). r2: the grant follows the pane token (`secretsCaller` in the three routes), never `x-hormesis-source-pane`; none = no grant. A granted folder whose real path is not real-userData plus the same relative path (a symlinked tree or asset folder) grants nothing (`src/main/services/artifact-snapshot.ts:41`). |
| Reply path | `src/main/services/judge-reply.ts` | Through `ptyManager.queueInput` (WS-027 inbox) only; one inbox item per card. |
| Wiring | `src/main/services/judge-service.ts` | Provenance, Needs-you toast, decide → reply, await, expiry/retry tick, `JUDGE_UPDATED`. |
| API | `api-server.ts` `/api/judge*` | `request`, list, `GET /:id` (the deploy gate), `/:id/await`, `/:id/ack`. |
| MCP | `mcp-server/server.ts` | `workspace.judge.request / get / await / ack / list`. |
| UI | `src/renderer/components/judge/` | `JudgeHost` (events), `JudgeViewer` (pop-out), `JudgeVideo` (563 player and video pair), `JudgeDecisions` (per-project list), `HumanActionBadge` (§3.8 pill), `judge-model.ts` (keys, labels). |

## Lifecycle

`pending` → `approved | rejected | picked` (viewer) · `superseded` (new version with the same `key` / `supersedes`) · `expired` (`expiresAt`).
Gate status (`judgeGateStatus`): pick ⇒ `approved`; **any card with `supersededBy` ⇒ `superseded`** even if it was approved.

Delivery ledger (`delivery.state`, forward-only): `none → inbox → typed | hook → acknowledged`; `parked` = the inbox could not take it (pane gone), retried by the 15 s tick. The line is never typed onto a touched composer; the inbox hands it to a Claude agent at its top-level hook boundary (never a subagent), a Codex agent gets it when the human clicks the pane's chip.

## Videos (563, 3 Nov)

- `{kind:'video', path, poster?}` plays on the card (`JudgeVideo.tsx`): native controls, sound on, `preload="metadata"` (first frame), never autoplay; it fits the media area whole (`judge-video.css`). A `file` with .mp4/.mov/.m4v/.webm is normalised to `video`; a `file` video posted before 563 plays too (`isVideoFile`, `JudgeViewer.tsx`).
- A `pair` of two videos is stored `format: 'video'` and plays side by side under one play/pause and scrubber; the longer cut leads the clock, a shorter cut past its end holds its last frame, and one side's sound plays at a time (Before first). A video beside a picture or document is refused (`normalizeArtifact`, `src/shared/judge.ts`). Side titles follow 284 (`pairSideTitle`): "Before · Facebook" on an approve card; two cuts that are the choice (FB vs IG) go as pick options named like the side labels, and then the labels stand alone.
- Snapshot cap is per file: `judgeArtifactCap` = 200 MB for a video, 64 MB otherwise. Snapshots are APFS clones (`COPYFILE_FICLONE`, `src/main/services/artifact-snapshot.ts`), so a big video doesn't block main.
- Thumbnails come from one rule, `judgeThumbnail` (`src/shared/judge.ts`): an image, a non-video pair's After, or a video's poster; never a video file.
- Space on the focused card plays/pauses the shown video; Z (picture zoom) does nothing on a video; P opens it in Preview.
- "Count as approve?" (`readsAsApproval`, `src/shared/judge-approve-words.ts`): a short typed answer made only of approval words and fillers (EN + RO, no `?`, no negation, ≤ 8 words) offers Approve with the text as its note. One click by the human; ↵ still sends the text as an answer.

## Opening the surfaces

- `window.dispatchEvent(new CustomEvent('workspace-open-judge', { detail: { cardId } }))` — the viewer.
- `workspace-open-judge-list` `{ projectId }` — Decisions (project context menu → "Decisions…").
- The Needs-you toast carries `judge: { cardId, version, thumbnail, choices }` and a `judge:open:<id>` action; Home Work rows carry `judgeCardId`.

## Keyboard (viewer)

↵ approve — only while no comment is typed and no pick is highlighted; ←/→ highlight a pick, ↵ confirms it; from the comment box ⌘/Ctrl+↵ submits only a highlighted pick; R focuses the comment box; Reject is always the button; Esc closes. One decision per card, so nothing keyboard-only can reject.

## Replay

The Needs-you notice is in-memory. `hydrateJudgeNotices()` (JudgeHost mount, and on any `JUDGE_UPDATED` for a pending card) rebuilds it from `judge.list({state:'pending'})` with the same `attentionKey` / `incidentId` as the live post (`judgeAttentionKey`), `delivery: 'replay'`, `quiet` (bell + Work row + badge, no bar line, no native notification). Main's `resolveJudgeNotice(card)` clears both.

## Quirks

- Snapshot paths are served over `hw-file://local/<abs path>` (`judgeFileUrl`).
- `originKey` must mirror `notificationContext`'s `agentKey` so `resolveJudgeNotice` clears the right notice; a caller with no pane/run/project uses `judge:no-origin` as its source domainId.
- Expiry is computed on the tick **and** lazily on `getJudge` / `listJudge`.
- The judge routes sit between **Tasks** and **Accounts** in `api-server.ts`: several suites slice route source by section markers (`/api/agents/active` → `// ── Agent resumed`, `/api/agent-tool-done` → `// ── Toast`, `/api/toast` → `// ── Projects`), and a new route inside a slice breaks them.
- `mcp-server/instructions.ts`: the JUDGE paragraph must stay after the first 2000 chars (`workspace-guidance.test.ts` checks the draft-safe sentence sits inside them).
