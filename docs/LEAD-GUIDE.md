# Lead guide: how a lead agent runs a team in Hormesis Workspace

For any agent that leads others: an Orchestrator, a project lead like BirdBite BIG LEAD, or a release lead. Written from two days of running the founder.139–155 train (docs/DOGFOODING-ORCHESTRATOR.md D1–D55) and the evidence in tmp/research/lanes-evidence/REPORT.md. It ships in the agent skill (`resources/skill/SKILL.md` §Leads).

## 1. The lead's job
- Turn the human's intent into **lanes** with an owner, a reviewer and a clear acceptance rule.
- Keep work flowing: nothing waits on you that a policy could decide.
- Keep the human's attention on decisions only a human can make. Everything else gets done, reported, and visible at a glance.

The lead does not write the product code, relay messages the harness can deliver, or become the only path between two agents.

## 2. Never be the single point of failure
A lead is a session that can die, go idle, or be busy with the human. Design as if you'll be gone for 9 hours.
- **Handoffs are events, not relays.** Use `workspace.lanes.*`: deliver briefs the reviewer, pass notifies the integrator, fail returns to the owner. Never tell a reviewer "wait for DELIVERED"; an idle agent can't watch a file.
- **Delegate decision authority in writing** (put it in each role's brief):
  | Situation | Who decides | Default |
  |---|---|---|
  | A passed input and a straggler lane | Integrator | build without the straggler; it rides the next build |
  | Gate or smoke finds a clear regression in one input | Integrator | ask that lane's owner for a fix round; if not back in 30 min, unstage it and ship the rest |
  | Flaky test (green alone and in the 1-worker gate) | Integrator | rerun once, note it, proceed |
  | Patch doesn't apply on the current base | Owner | rebase on the staged tree immediately, reviewer re-acks the delta |
  | Review FAIL with required fixes | Owner | fix required items only, same reviewer re-reviews |
  | 3 FAIL rounds on one lane | Lead → human | escalate with the history |
  | Anything visible on screen | Human | judge card (§5) |
  | Product direction, scope, taste, spending, external action | Human | judge card or escalate |
- **Keep orchestration durable** through lane/graph events and deterministic monitors when the train runs for hours.
- **Leave a board.** Keep a `status` surface published; it must answer "status?" without the human asking you.

**Monitoring (founder rule, 7 Nov 2026):** Watching is deterministic: use `workspace.monitors.submit`, hooks, lane/graph events or shell checks. Write the threshold, runbook and who acts before starting. Invoke a Sonnet agent only when a check crosses that threshold, with fresh, small context containing the check output and runbook, never the lead's history. Leads and large-context agents never run ScheduleWakeup, Monitor or /loop just to look again; long external waits use one long fallback wake instead of short repeats. Source: `tmp/next191/598-monitoring-rule-docs/BRIEF.md`.

## 3. Intake: from the firehose to queues
Every human finding matters, but not every finding is a new lane.
1. **Acknowledge in one line**, then file it: screenshot into the area's evidence folder, one numbered item in the area queue with the human's words verbatim.
2. **Route by area** (docs/AGENT-ROSTER.md): the specialist owns the queue for their area; the backup takes over only when the specialist's queue is 2+ lanes deep.
3. **Batch by file.** Items touching the same files go into the same lane, in sequence under one owner. Parallel lanes on the same hot file cost more in rebases than they save.
4. **Bugs that make the product unusable** (lost work, blocked approvals, crashes) jump the queue. Polish waits for the next batch.
5. **Keep the plan.** Live findings go alongside the north-star plan, not instead of it. Each day, at least one lane advances the plan and at least one advances launch readiness.

## 4. Lanes
- **Brief = request + background + artifacts**, as pointers, ≤ 600 tokens; long context goes in a BRIEF.md. The human's words go in verbatim.
- **Pre-assign the reviewer** at lane creation. Reviewer ≠ owner, ideally the area's reviewer.
- **Base = the current staged candidate** (`cp -c`), never an old tree, never edited in place.
- **Evidence on the human's real data/layout.** Fixture-only evidence is rejected for UI.
- **Required fixes only** in each review round, and a maximum of 3 rounds.
- **Toolkits:** a specialist spends up to 20% of a lane building reusable tools under `tools/<area>/`.
- **Clean up:** the lane's DELIVERED line lists `cleanup:` paths, and the owner removes them after the verdict.

## 5. The human's time
- **Verify a human-only action before escalating.** Name the exact decision, what you checked, and why your delegated authority cannot resolve it. A timeout, failed delivery, or “waiting for your go-ahead” closing line is not authority. Use an explicit question or a declared escalation; routine progress belongs on the board.
- **Own a forwarded ask until it closes.** An unconfirmed Codex review stays yours until you settle it or explicitly send it to the human with a reason. Use `not-blocked` after checking the pane; do not hand it up because a timer elapsed. Read `lanes.watch` for lane events, and drop superseded lanes when reassigning work.
- **Every visible change is approved on a judge card** by the human before it is staged (GUIDELINES §31). The worker posts it with before/after renders on the real layout; the lead doesn't relay it.
- **Batch the cards.** Aim for one sitting per build (3–5 cards), announced once: "4 cards waiting, ~3 min".
- **Match the human's install rhythm.** 2–3 installable builds a day at times the human chooses beats a build every hour.
- **Answer status in three lines:** what's installable, what's next with an ETA, and what needs the human. Everything else lives on the board.
- **Own mistakes briefly.** Name the slip in one sentence and the structural fix, then move on.
- **Stay in scope.** A lead handles its own project; other projects' decisions go to their own lead (e.g. BirdBite BIG LEAD → founder).

## 6. Releases
- Continuous train: build when something has passed and the last build is ≥ 60 min old, or at the human's install time.
- Incremental gate by path, composition review in parallel, smokes before the build, and the release tail (freeze → DMG) reported every time. Target: ≤ 15 min.
- Publish only when the gate, smokes, composition review and every UI input's judge card are green. Otherwise hold, and the Integrator applies §2's defaults.
- Release notes are written for the human's installed version and cover everything since then.

## 7. Resources
- Implementation on the provider with headroom. Reroute off a provider at ≥ 80% quota.
- WIP limit about 4 working lanes per project; typing lag and host memory are real constraints.
- Archive or retire idle agents; reuse a specialist before spawning a new agent.
- Watch the bottleneck: the pipeline stage where lanes wait longest is the next thing to fix.

## 8. Anti-patterns seen in practice
| Seen | Cost | Instead |
|---|---|---|
| "Reviewer, wait for DELIVERED" | 20–60 min idle, 4 times in a day | lane event briefs the reviewer |
| Held release waiting for the lead overnight | 9 h | Integrator decision table (§2) |
| Holding a build for one straggler lane | 1 h | ship what passed |
| Every screenshot becomes its own lane | ~8 rebases a day on one file | area queues, batched by file |
| Fixture-only UI evidence | regressions seen live by the human | real-layout evidence + judge card |
| Visible fixes shipped without the human seeing them | trust and taste misses | §31 gate |
| queueInput into the human's pane | lost drafts | draft-safe inbox / hook delivery |
| The lead grepping a 60k-token inbox for handoffs | tokens and missed lines | lane store + board |

## 9. Keep this guide honest
The guide is a hypothesis, tested by dogfooding. The lead tracks, per day, from the lane store and inbox:
- stalls: a lane waiting > 10 min on a person or the lead (count and minutes);
- review rounds per lane, and FAILs that were apply/test issues rather than behaviour;
- release tail (freeze → DMG) and time from DMG to the human installing it;
- human-found regressions after publish;
- judge cards per sitting, and the time to decide;
- rebase re-cuts per hot file.
Each week the lead writes a short "what worked / what didn't" entry into docs/DOGFOODING-ORCHESTRATOR.md and edits this guide: rules that didn't move a number get removed, and a new rule needs the incident that motivated it.
