# Plan: attention policy — the human dictates what reaches them (founder, 17 Sep: "I should be able to dictate in time what reaches me and what doesn't")

Status: plan + s1, 18 Sep 2026. Owner Nils Y., reviewer Priya Z. Brief: `tmp/next158/attention-policy/BRIEF.md`. Shipped before this: attention-routing s0/r2 (167): who an ask reaches (worker → lead, founder in conversation → board).

## Model
Every notification is an **attention item**: `{ class, source: { projectId, paneId, laneId }, severity }`. Classes: `permission`, `judge`, `escalation`, `question`, `parked`, `lane`, `release`, `health`, `failure`, `routine`. The **channel** an item goes to: `now` (native + sticky in-app), `next-sitting` (in-app only, queued in Needs you, no native), `digest` (held, rolled into the next digest card), `board` (nothing emitted; the Home rows/boards already show it), `mute` (dropped, counted).

**Policy** = rules, most specific first (more match keys wins; then newest): `{ id, match: { class, projectId?, paneId?, laneId? }, channel, until?, createdAt, hits }`. **Defaults** (brief): permission, escalation → now; judge → next-sitting; question → now for the founder's leads (s0 decides who); parked → next-sitting; lane → board; release → digest (+ one `now` on publish); health red → now, amber → digest; failure → next-sitting; routine → board.

**Modes:** `normal`; `focus` (only `now` reaches; the rest is queued as next-sitting); `sitting` (the deck is open: queued items are delivered in-app now, nothing native); **off-hours** (22:00–08:00 by default: only permission + escalation reach; the rest waits). Modes and off-hours live in `settings.attention`.

**Where it runs:** one place, `pushToast` (every producer already funnels there: judge, escalate, hooks, lanes, releases, health, parked messages). `attention-router.ts` (pure) decides `{ channel, rule, why }`; `toast.ts` applies it: `now` = today's path; `next-sitting` = `quiet` + no native; `digest` = buffered; `board`/`mute` = not emitted, recorded. Every emitted item carries `attention: { class, channel, rule, why, mode }` — "why did this reach me".

**Dictating it:** (1) on the item: the toast's action buttons (s1: "Digest this class", "Board for this agent", "Mute today"; s2: the full route menu on cards and Needs-you rows); (2) MCP `workspace.attention.route` (an agent may route only its own items: source.paneId = caller), `.list`, `.why`; (3) Settings → Attention (s2, judge card): rules as rows with hit counts, modes, off-hours, digest times.

**Digest:** at `digestTimes` (09:00 / 13:00 / 18:00) one card: what shipped, what needs you (count), what stalled, what was muted (count), from the buffer + the lane store.

**Learning:** every item records `{ class, source, channel, decision: dismissed | acted | expired, timeToDecideMs }` (renderer TOAST_ACTION / dismiss). Weekly (Monday 09:00) a pure `proposeRules(records)` posts ONE judge card with pick choices ("You dismissed 14 of 15 lane notices — move to digest?"); nothing changes without the approve. s2.

## Slices
- **s1 (this lane, main + shared + MCP, non-visual):** router + policy store + audit log; modes + off-hours; producers stamped; `attention` on every toast; interim buttons; digest timer; MCP route/list/why; tests (precedence, until-expiry, modes, every producer routed).
- **s2 (renderer, judge card):** route menu on toast cards + Needs-you rows, Settings → Attention, mode toggle in the cockpit, the digest card, learning card.

## Non-goals
Replacing the s0 recipient routing (it stays: who an ask reaches); changing the Needs-you heuristics; anything that hides a native permission prompt.

## Lane 460 admission rule (22 Oct 2026)

Only a human-only action may interrupt. A class label, question-shaped prose, timer, delivery failure, or agent rank is insufficient. Native permission/dialog and interactive input requests retain their authority boundary. A judge decision, declared escalation with a reason, monitor review, or explicit owner handoff carries an admission rule; routing preferences can defer these but cannot manufacture human authority for routine status.

Questions and parked messages default to the board; release, capacity, failure and Health notices to the digest. Persistent red Health findings open one incident rather than repeating each TTL. Auto-lane notices go to the lead's bus; docs-target lanes produce no notices. The lane record and required worker/reviewer handoffs remain.

Unconfirmed Codex auto-review observations are checked against native rollout command completions before lead triage. Unknown or ambiguous identities stay pending; they do not become native permissions. Only the recorded lead's explicit `to-human` with a reason admits a human review. No timer or failed inbox delivery does so. A refusal alert retires after the lead window when its worker has resumed working or is idle; this never marks the refused action or task complete.

`attention.admission` names the admitting rule; `attention.rule` names the channel rule. Daily JSONL events in `userData/attention/interrupts-YYYY-MM-DD.jsonl` record producer, action key, admission/channel rules and presentation/closure/explicit not-needed feedback. Health shows actual emitted interruptions separately from routed counts over the last 24 hours. Replays and in-place updates do not count again. Both in-app-only and native-capable presentations count once, after foreground suppression. Journal failures are visible as incomplete counts. The existing “Not a question” action supplies explicit feedback; closing an item is not evidence that it needed the human.
