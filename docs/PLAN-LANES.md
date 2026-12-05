# Plan: Lanes — structured handoffs sized for token overhead

Founder ask (2026-09-16): "optimize this for Hormesis Workspace taking into account token overhead as well as benefits". Evidence base: `tmp/research/lanes-evidence/REPORT.md` (MAST, CAID, TalkHier, MAS-PromptBench, blackboard vs message-passing, DynTaskMAS). Trigger: D54 — three delivered patches waited 20 min on idle reviewers because the assignment lived only in the Orchestrator's head.

## 1. Principle: pay tokens only where the studies show a return

| Where the evidence says value is | Effect | What we build |
|---|---|---|
| Reviewer-only close + objective gate | +5 to +16 pp task success; error amplification 4.4× vs 17.2× | lane can't reach `passed` without a reviewer verdict **and** the gate command (tsc/vitest/build) |
| Persisted artifacts, not re-narration | 13–57 % over message passing; fidelity decays per retelling | handoffs carry **pointers** (patch path + SHA + REPORT path), never pasted content |
| Event-triggered async | 21–33 % wall-clock, utilisation 65→88 % | `delivered` event auto-briefs the reviewer; `passed` auto-notifies the Integrator |
| Brief = request + background + artifact refs | dropping background costs 9 pp | brief template with three fixed slots, size-capped |
| Structured message slots | only 2–5 pp | **no chat protocol**; the lane record *is* the message |

Coordination overhead in the literature is 58–515 % extra tokens. Ours today: the Orchestrator inbox is ~61 k tokens of free text (285 messages) that I re-read to find handoffs; a lane's 5 reviews cost ~6 k tokens, its brief ~2.6 k. The waste is in the **re-reading and re-deriving**, not in the reviews.

## 2. The lane record (small on purpose)

`userData/lanes/<laneId>.json`, ~300 bytes, written by the harness, readable by every agent via `workspace.lanes.*`:

```json
{ "id": "151/hr-live-selection", "project": "HormesisWorkspace", "release": 151,
  "owner": "<sessionId>", "reviewer": "<sessionId>", "integrator": "<sessionId>",
  "base": "/private/tmp/hormesis-founder-151-zjqLDAEk", "baseSha": "76eef8e7…",
  "brief": "tmp/next151/hr-live-fixes/BRIEF.md#1",
  "state": "delivered", "round": 1, "maxRounds": 3,
  "artifacts": { "patch": "…/hr-live-selection.patch", "sha": "61645547…", "report": "…/REPORT.md#selection", "review": null },
  "gate": "npx tsc --noEmit && npx vitest run src/renderer/home && npx electron-vite build",
  "events": [ ["07:41","assigned"], ["06:41","delivered"] ],
  "tokens": { "owner": 0, "reviewer": 0 } }
```

States: `assigned → working → delivered → reviewing → passed | failed(round n) → staged → shipped`, plus `escalated` (round > maxRounds) and `dropped`. **Terminal states are set by the record, not by the agent saying "done".** Only the reviewer session can move `reviewing → passed|failed`; only the gate result can unlock `passed`.

## 3. Events and what they cost

| Event | Harness action | Tokens |
|---|---|---|
| `assigned` | reviewer gets a **60-token** notice: "Lane X assigned to you; you'll be briefed on delivery." No work yet. | ~60 |
| `delivered` (owner calls `workspace.lanes.deliver({id, patch, sha, report})`) | harness verifies the SHA, runs the gate on a clone, then briefs the reviewer via draft-safe queueInput with **pointers + the gate result** (≤400 tokens). Clock starts. | ≤400 + gate (0 LLM) |
| `failed` | reviewer's REVIEW.md path + its `Required:` lines go back to the owner (≤300 tokens); `round++` | ≤300 |
| `passed` | Integrator notified with patch + SHA (≤100 tokens); stage-check runs without an LLM | ≤100 |
| stall (`delivered` > 10 min with idle reviewer, or `reviewing` > 45 min, or `working` > 2 h with no owner output) | Home bottleneck badge on the lane + Orchestrator inbox line; no agent tokens | 0 |
| `escalated` | founder judge card with REVIEW history | 0 until the founder answers |

Net per lane: **< 1 k tokens of harness-generated text** versus today's pattern (Orchestrator re-reads ~61 k inbox, re-briefs at 300–600 tokens per relay, reviewers re-derive base/apply state).

## 4. Rules that keep overhead down (from the evidence)

1. **Pointers, never content.** A brief or handoff that pastes a diff or transcript is rejected by the tool (size cap 2 k chars, must reference files).
2. **Three-slot brief:** *request* (what + acceptance rule), *background* (why, founder words, decision ids), *artifacts* (base, files, fixtures). Capped at ~600 tokens; anything longer lives in a BRIEF.md the brief points to.
3. **Reviewer reads REPORT + diff + gate output, not the owner's transcript.** The transcript is available on request (`lanes.transcript`) but off by default; TalkHier/CAID show artifacts carry the signal.
4. **maxRounds = 3, then escalate.** WS-027 took 9 rounds; after 3 the founder or a lead decides, which is cheaper than round 4–9.
5. **WIP limit per project: 4 lanes `working` at once** (host memory and typing lag are the binding constraints today, not quota). New lanes queue as `assigned`; the queue is visible on Home.
6. **Don't lane tightly-coupled sequential work** (single agent with a gate command is cheaper: single-agent matches multi-agent at equal budget) or one-file fixes (owner self-verifies with the gate; reviewer optional).
7. **Token accounting per lane** from the session transcripts (input/output/cache) → `tokens` field → project ledger (PLAN-RESOURCE-ALLOCATION R1a). Home shows tokens and wall-clock per lane, so a lane that costs 3× the median is visible.
8. **No lane chat.** Agent→agent questions go as a `question` event on the lane (pointer to a file), answered by an `answer` event; both are visible on the lane card. This replaces the free-text inbox for lane traffic; the inbox stays for everything else.

## 5. Expected effect on our numbers

- D54-type stalls (handoff waiting on a human relay): **0** by construction — the event briefs the reviewer.
- Reviewer idle-while-waiting: from ~20 min per slip to the queueInput latency (seconds).
- Orchestrator tokens per release: the inbox re-read goes from ~61 k per scan to reading lane cards (~300 bytes each; ~1 k tokens for a 10-lane release).
- Fix rounds: capped at 3 per lane (9 was the worst case).
- Throughput: with 4 concurrent lanes and event-triggered reviews, the 151 train (5 inputs) would have closed at ~07:15 instead of ~08:00 — the reviewer briefs were the only gap.
- Cost: the harness text is < 1 k tokens per lane; gate runs are CPU, not LLM. The one real token cost is reviewers themselves, which the evidence says is where the return is.

## 6. Phasing

- **152 (interim, no code):** reviewer briefed at assignment; Integrator's `queue.json` keeps `{lane, owner, reviewer, sha, state}` by hand; Orchestrator watcher flags `delivered` + idle reviewer.
- **153 — Lanes v1 (1 worker + reviewer, ~1.5 days):** lane store + `workspace.lanes.create/deliver/review/status`, `delivered`/`failed`/`passed` events with draft-safe briefs, gate-on-clone, Home lane card with state + hourglass/hand badges, stall detector → bottleneck badge. Reuses the graph runner's verdict parsing and the Integrator apply-check.
- **154 — Lanes v2:** token accounting per lane into the R1a ledger, WIP limits + queue, `maxRounds` → judge card escalation, `question`/`answer` events, agent skill contract ("deliver through `lanes.deliver`, never a free-text DELIVERED line").
- **Later:** graph runs emit lanes for each node so hand-run and graph-run work share one view; lead agents open lanes themselves.

## 7. What we are not building
A general messaging protocol (AMP/0 stays as the envelope for non-lane traffic), lane chat threads, or any lane state that an agent can set by saying so.

## 8. Specialized agent memory and precooked role context (founder, 07:55)

Evidence: dropping the *background* slot cost 9 pp (TalkHier); Anthropic's multi-agent post attributes duplicate work to vague briefs; MAST's biggest bucket (32 %) is agents not knowing what the other side needs. All three are "missing context", which a role pack supplies once instead of every brief.

**Role packs** — one file per role, ≤ 2 k tokens, injected at spawn (the skill mechanism already ships `resources/skill/SKILL.md`; packs are group-level additions: `Reviewer`, `Integrator`, `Home-map worker`, `BirdBite lead`):
- what the role does and does not do (reviewer: applies on a clone, never edits candidates, verdict line format, gate command, where REVIEW.md goes);
- the current release's fixed facts (candidate path, base SHA, stack order, gate) — generated by the harness from lane records, not hand-written;
- **known pitfalls for this role**, curated from lane outcomes: every `failed` round adds a one-line pitfall ("hittest vs resize import at HomeActivityMap.tsx:20 — keep both"; "electron-vite shim breaks on strings ending in `import`"; "founder fixture has no leads — test on the real layout").

**Token math.** A 2 k-token pack sits in the prompt cache after the first turn, so it costs ~2 k input once per session and near zero after. It replaces what reviewers re-derive today per lane (finding the base, the stack order, the gate, the review format: several thousand tokens of tool calls each time) and the relay text I type per handoff. Net negative overhead as soon as an agent does more than one lane, which is the reuse-agents rule already.

**Specialized memory** — per role, not per agent, so it survives pane archiving and account moves:
- `userData/role-memory/<role>.md`, appended by the harness on lane events (pitfalls from `failed`, conventions from `passed`), pruned to the last N and to what still matches the tree (an entry naming a file that no longer exists is dropped);
- agents may propose an entry (`workspace.roles.remember`), the harness stores it as *proposed* until a lead or the founder accepts, so memory can't drift on one agent's say-so;
- read-only for agents; shown on Home per group ("Reviewer memory: 14 pitfalls, 3 proposed").

**Guardrails.** Packs are pointers plus rules, never transcripts; anything over the cap is split into a file the pack references. Facts that change per release are generated, not remembered. Stale entries are the main risk (MAST: agents act on wrong context confidently), hence the tree check and the accept step.

**Phasing.** 153: generated release facts in the reviewer/Integrator briefs (cheap, needs lanes v1). 154: role packs at spawn + pitfall capture from `failed` rounds. 155: proposed/accepted role memory with Home view.

## 9. Cycle time: where a 2.5 h release goes, and what to cut (founder, 2026-09-16 09:35)

Measured on 151/152 (one lane, then the train):

| Phase | Today | Waste in it | Cut to |
|---|---|---|---|
| Worker builds the fix | 60–90 min | tree copy + node_modules (fixed: cp -c), reading code cold (role packs §8), hand-made evidence | 45–60 min |
| Waits for reviewer | 0–60 min | idle reviewer not woken (D54) | ~0 (lane event) |
| Review | 30 min | reviewer re-runs the same apply/tsc/vitest/build the harness could run on delivery | 15 min (judge behaviour only; harness posts gate result with the brief) |
| Relay to Integrator | 0–20 min | me noticing | ~0 (lane event) |
| Release tail: full gate → Quill → build → smokes → notes | 45 min | serial; full 4,166-test gate after every stage; smokes after the build | ≤ 25 min: incremental gate, Quill in parallel, pre-build smokes |
| **Rework** (FAIL rounds, live regressions) | 1–2 rounds per train | fixture-only evidence (selection ring passed on fixture, failed live) | real-layout harness mandatory for Home lanes |

Instructions sent to the Integrator for 152 (incremental gate, parallel Quill, pre-build smokes, fixed 11:15 freeze, tail time reported in the DELIVERED line). Lanes v1 removes the two wait rows; role packs and the harness-run gate shrink build and review. **Measure it:** each lane record carries `working / waiting-review / reviewing / waiting-stage` durations into the R1a ledger, shown per release on Home — the bottleneck view the founder asked for is this table, live.

## Reviewer availability (626 implementation, 12 Nov 2026)
At delivery, choose an independent reviewer of the author's opposite provider from authorized project reviewer roles, using live status, composer/dialog state, current account/Codex capacity and open review assignments. Reserve one assignment per pane; start a new pane only inside the existing live budget. Archived panes are never revived by selection. Re-read eligibility before dispatch (`src/main/services/lanes/reviewer-capacity-host.ts:19`, `src/main/services/lanes/standing-reviewer.ts:111`).

Unknown Codex quota without a live candidate leaves the review open; it does not authorize a waiver. If no opposite-provider reviewer can take the work with observed capacity or exhaustion, record a same-provider waiver with the reason and available quota/reset evidence, then require that independent review. Failed startup retires the attempt and retries once per delivery/slot; late receipts/verdicts cannot restore the retired assignment. Another failure leaves the review open and informs the lead. A waiver or timeout never substitutes for a verdict, a green gate or a required human/judge decision (`src/main/services/lanes/service.ts:473`, `src/main/services/lanes/service.ts:541`, `src/main/services/lanes/machine.ts:207`).

## How a lane ends (694 lane 5a, 25 Nov 2026; r5)
- **Nothing closes a lane on its own** (r4, Lena T.'s ruling after three review rounds of close races). A lane ships when its lead or integrator merges or ships it. A lead closes the backlog by hand with `lanes.drop`, 482's, which still refuses while work would be lost (`src/main/services/lanes/service.ts:863`).
- **The merged report** (`lanes.status({ mergedReport: true })`, read only) lists open lanes whose delivered commit is an ancestor of the target's tip. Each row shows branch, sha, merge commit, age and the checkout's dirty/untracked state (`src/main/services/lanes/service.ts:1301`). A squash, a cherry-pick, the same content or a patch file is not listed as merged.
- **Released** needs a named release that holds the commit (a release commit or a release tag); until then a shipped lane reads "merged" (`src/shared/lanes.ts:88`).
- **A lead's "shipped"** (`lanes.drop({ because: 'shipped' })`) is recorded as said: "closed by its lead as shipped, not verified". **Passed 48 h:** one nudge per passed episode, to the integrator. Nothing folds it: a lane leaves Pulse only when it is closed.
- Measured on the 24 Nov capture: `tmp/next191/694-pulse-review/DELIVERY-5-lanes.md`.
