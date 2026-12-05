# Hormesis Workspace philosophy

Canonical product intent · 2026-09-13 · Mira A. — Product Documenter, coordinated by Atlas Lead.

Workspace is a continuous, spatial operations console for human-directed work. It should make outcomes, responsibility, activity, evidence and decisions understandable while preserving the user's control and attention. The useful result is accepted work, not a large population of busy agents.

**“Hormesis Workspace must behave like an instrument, like a tool and a game at the same time.”** It should be visually beautiful. As an instrument, it offers calibrated, truthful, legible gauges with units, ranges and freshness, glanceable signals and responsive, stable controls. As a tool, it enables useful direct action with precision, user control and minimal friction or overhead. As a strategy game, it makes spatial hierarchy, objectives and next moves clear, with satisfying feedback for actual project/business advancement—never artificial points or rewards for idle agent busyness. This is central product intent, not a claim of implemented acceptance.

This document consolidates the user's expressed philosophy and concrete acceptance expectations. The principles and examples below are **normative targets**, not a claim that they all work today. The dated evidence ledger separates reported implementation from plans and unresolved findings. This is a product reference, not another full agent instruction payload; runtime contracts belong to their existing guidance owners. It grants no operating authority.

## 1. Home is the ongoing place of work

Home should remain useful throughout a working day: a continuous spatial view of projects, visible graphs and subgraphs, their agents, current outcomes and relevant relationships. The user should understand what belongs together, who coordinates it, where work is converging and where intervention is needed without reconstructing terminal conversations. A list of cards or a transient launch dashboard is insufficient.

The actual Hormesis Workspace logo/brand should be the obvious clickable Home destination. Its placement and interaction feedback should make that purpose discoverable, without a redundant Home sidebar line or an oversized generic Home icon. Give this destination an accessible Home name and keyboard activation.

**Brand navigation acceptance example:** From a project terminal, the user recognizes and clicks the Hormesis Workspace brand to return to Home; the same destination is reachable and activatable by keyboard with visible focus. No duplicate Home row or oversized generic icon competes with it. Returning to the terminal preserves its unsent draft. This is desired behavior, unverified until a Home implementation report provides evidence for this scenario; earlier Home icon checks do not establish it.

Project containment, tab grouping, graph membership, execution dependencies, review relationships and coordination hierarchy are different facts. Show them distinctly and derive them from recorded metadata. Leads and domain entry points must be obvious; the organization can adapt as work changes. A hierarchy records responsibility without forcing every conversation through the root lead. Missing provenance must remain visibly unknown rather than inferred from a shared directory, title or nearby position.

**Acceptance example:** From Home, a user identifies a project lead, opens a child graph and follows its specialist back to the responsible coordinator. A cross-project peer remains recognizable as a peer. A run with no recorded coordinator says so. Directly addressing a domain lead does not silently create a duplicate owner.

### User-described reference: BirdBite

The user describes BirdBite's persistent left sidebar and large main working surface displaying actual invoices as the reference for Workspace's projects, graphs, agents and artifacts: “Not new web sites, but tools; Apple had a baby with the guy that invented Linux.” This is the user's design reference, not a claim that BirdBite source or its implementation was inspected for this document.

Translate that reference into coherent native polish, restrained typography and chrome, excellent interaction states and accessibility, combined with powerful, transparent, inspectable and composable tools. Support keyboard-friendly direct manipulation and progressive complexity: common actions are immediate, with deeper capabilities available in context when needed. This expresses the instrument/tool/strategy-game principle through the working layout.

Keep the left sidebar persistent and spatial navigation stable. Give actual working objects a generous main surface; contextual docks and inspectors reveal details and actions without losing the user's place, selection, camera or drafts. Avoid landing-page headers, giant titles, nested dashboards, decorative card grids and duplicated navigation. These are future design requirements, not claims about shipped behavior.

**Object-first acceptance example:** Select a project in the persistent sidebar and work directly with its graphs, agents and artifacts in the main surface. Inspect an artifact's evidence in a contextual dock, then close it: the graph remains at the same location and selection, and the terminal draft is intact. No intermediary dashboard or promotional header displaces the objects.

**Progressive-complexity acceptance example:** A keyboard user selects an agent, invokes its primary action and inspects the recorded result with visible focus and clear state feedback. Advanced evidence and composition controls are available contextually without occupying the everyday workspace. Returning to the graph preserves spatial orientation. These scenarios require implementation and accessibility evidence before acceptance.

## 2. Spatial interaction protects attention

Use meaningful information density, restrained color and purposeful motion. Visual emphasis should explain state, responsibility or a real event. Preserve the warm, quiet visual foundation in [Design principles](DESIGN_PRINCIPLES.md); do not turn the map into a decorative animation, a giant raw-message overlay or an inventory of oversized cards. Concise intent and evidence should be readable, with full detail available on inspection.

The game-like app experience means responsive hover, press and selection feedback, meaningful animations, spatial continuity and immediate legibility of what can be interacted with and what is happening. Feedback should make actions feel direct and their results clear. Keyboard users need equivalent access and visible focus. Reduced-motion preferences must preserve the same information through clear static state changes; animations must not be required to understand activity. Neither feedback nor background activity may steal focus or disturb drafts.

**Interaction feedback acceptance example:** Hovering a graph node reveals its affordance, pressing it responds immediately, and selection remains visibly distinct after its terminal opens. A recorded delivery animation makes direction legible while the map retains its spatial arrangement. Keyboard activation reaches the same result. With reduced motion enabled, clear state and direction cues communicate that delivery without animation, and an existing draft and the user's focus remain intact. This scenario is desired behavior, not implemented acceptance until supported by a Home report.

### Semantic motion: enchanting because it means something

The user's direction is: “Animation of working agents should be enchanting, all movements/visual ideas should convey real information.” Motion should share the smooth, coherent instrument/game aesthetic while making actual activity easier to understand. The vocabulary below is future intent, not a claim of current implementation evidence.

**All motion must be fast and snappy:** old Windows desktop utility immediacy with modern “2030” animation, in the user's description. Functional response and input are immediate; animation never gates work. Every transition is reversible and interruptible, resolves to the latest intent and does not queue animations. Avoid floaty motion, spring overshoot and cinematic lag. These requirements apply across the motion vocabulary and app-wide flow, not just selected controls.

Proposed calibration starting points—not measured rules or existing guarantees—are **60–100 ms for hover/press**, **100–160 ms for small opening/selection transitions**, and **at most approximately 200 ms for larger pane changes when needed**. These are visual transition durations, never permission to delay input or functional state updates. Test and adjust against legibility, reduced motion, low-end hardware and the fleet performance budget; shorter or immediate transitions are appropriate when needed.

Direct resize and drag track the pointer without easing lag. Avoid terminal reflow on every animation frame; animation must not turn a resize into repeated expensive layout/refit work. Reduced-motion equivalents retain immediate response and meaning. Acceptance requires measured input/interaction latency and rendering cost under representative low-end and fleet conditions, not merely compliance with a duration number.

| Meaning | Intended motion and evidence |
| --- | --- |
| Active work | An alive rhythm while native evidence indicates active work. Cadence is an activity cue, not a measure of speed or percentage complete; missing evidence must not manufacture activity. |
| Recorded handoff | Directed, finite motion from recorded sender to recipient, once per event. It represents the recorded delivery state, never inferred acknowledgement or acceptance. |
| Verified stage completion | A brief fill/settle transition after verified stage acceptance. Do not fill progressively from elapsed time or a worker's unverified completion claim. |
| Blocker resolution | A clear, finite transition when evidence records the blocker resolved; its prior blocked state remains inspectable. It does not imply the whole task passed. |
| Waiting and idle | Idle stays quiet. Waiting has a distinct legible state and reason where known, rather than borrowing the active-work rhythm. Unknown activity stays unknown. |
| Selection | Immediate selection feedback identifies the user's target independently of workload: selecting an idle agent must not make it appear to work. |
| Opening and closing | Short, spatially coherent transitions for agents, graphs, inspectors and panels explain the actual origin/destination and retain surrounding context. Opening and closing use consistent reversible motion; navigation effects carry meaning as well as work effects. |

Source motion from actual events/state and preserve event identity so polling or remounting does not replay transitions. Avoid arbitrary fake progress or implied speed. Motion must not move the camera, jump the layout, steal focus or alter drafts. Provide reduced-motion equivalents through stable labels, icons, direction and state changes that retain the same information. Bound animation/rendering overhead at fleet scale and measure it under the overhead backlog; visual enchantment cannot justify degraded interaction latency.

Navigation targets must be immediately interactive: no arbitrary delayed controls or requirement to wait for an animation to finish. Opening/closing motion must not cause terminal remounts or refit storms, and must preserve camera position without drift. Reduced-motion navigation uses immediate state changes and clear origin/destination cues while retaining context. These are future design requirements; existing work-animation or dock checks do not establish navigation-transition coverage.

**Navigation-motion acceptance example:** Open an agent from its graph, inspect an artifact in a panel, then close the inspector and agent view. Short reversible transitions explain where each surface came from and returns to while the surrounding graph stays recognizable. Controls respond during transitions; repeated open/close does not remount the terminal, trigger refit storms, shift the camera or lose drafts. With reduced motion, equivalent immediate changes preserve orientation and keyboard focus. Verify each surface independently before claiming implemented coverage.

### App-wide flow and rollout acceptance

All meaningful app-owned window, pane and view changes—open, close, switch, expand and select—should use a consistent spatial transition language, not isolated decorative effects. Motion follows direct manipulation, remains reversible and interruption-safe, and never delays interaction. Rapidly reversing or switching targets must settle on the user's latest intent without stale selection, lost drafts or a displaced camera. Native OS windows retain native behavior: generic CSS transitions do not animate system window management. The app controls its content transitions and must not claim control over native behavior it does not implement.

The matrix below is **future rollout acceptance**, not an inventory of implemented transitions. Every applicable surface/action combination needs its own evidence, including reduced-motion behavior, stable user location/focus/drafts and measured bounded overhead at fleet scale. Record justified non-applicability separately; a pass for one surface does not accept the rest.

| Surface | Applicable changes to verify | Required acceptance evidence | Status |
| --- | --- | --- | --- |
| App-owned window content and top-level views | Open/close content, switch views, expand, select | Coherent origin/destination and latest-intent handling within app content; native OS window operations remain native. | Future / unverified |
| Projects, graphs and agent panes | Open, close, switch, expand, select | Direct manipulation and keyboard equivalents remain immediate; camera, selection and drafts stay stable; no terminal remount/refit storms. | Future / unverified |
| Inspectors, docks and panels | Open, close, switch inspected object, expand, select | Reversible context-preserving motion; interrupted transitions settle correctly without stale content or delayed controls. | Future / unverified |
| Cross-surface navigation sequences | Applicable combinations of all five actions | Consistent motion language through rapid reversals and target changes; reduced motion preserves meaning; measured fleet overhead stays within the established budget. | Future / unverified |

**App-wide flow acceptance example:** Begin expanding a graph, switch agents before it settles, open an inspector and immediately close it. The latest requested surface is usable immediately, selection and location remain coherent, and drafts survive. Repeat with keyboard navigation and reduced motion, then under the measured fleet workload. Test native window operations separately as native behavior; do not count content CSS as proof of OS-window animation. Record results per matrix cell rather than declaring all app transitions implemented.

**Semantic-motion acceptance example:** Observe one natively active agent, one idle agent and one waiting on review. Their states remain distinguishable before and after selecting the idle agent. Deliver one recorded handoff, refresh repeatedly, then accept one stage and resolve a separate blocker: each finite transition occurs only for its corresponding new event, with no fabricated completion, speed claim, camera movement or layout jump. With reduced motion, the same facts remain legible through static cues. At 80–100 agents, measure rendering cost and interaction latency, including missing-event cases; do not assume bounded overhead or acceptance without evidence.

Wheel zoom and drag pan should be predictable, with grab/grabbing cursor feedback. Camera position, zoom and selection should survive polling, agent activity, dock opening and dock resizing. Fit/recenter is an explicit user choice. Background work must not steal focus or change the active view.

The side terminal should attach quickly to the existing agent, resize naturally and retain unsent drafts across inspection and navigation. Inspecting an agent should not restart it. Background context delivery and agent replies must preserve the composer; identifying the correct session does not prove that typing into it is draft-safe.

**Acceptance example:** With a draft in one terminal, zoom and pan Home, inspect another agent, resize the dock, then return. The draft, selected agent and camera remain as expected. A new worker, incoming report or polling refresh never redirects the user. A message arrow briefly explains a recorded delivery without obscuring the work surface.

## 3. Leads coordinate, specialists own, reviewers verify

Leads retain the objective, acceptance criteria, constraints, ownership, dependencies and integration decisions. They delegate independent specialist work in parallel when useful and permitted, then reconcile findings and integrate the result. A coordinator-only assignment should not quietly become implementation. Small bounded tasks can remain with one worker when delegation adds overhead.

Leads explicitly decide which subgraphs can run in parallel and which should queue, using dependencies, measured capacity and throughput, provider budgets and shared resource ownership. Optimize useful accepted outcomes rather than the number of busy agents. Agents choose priorities and decomposition; a deterministic scheduler enforces concurrency, budget and resource limits. Scheduling should use bounded event-driven checks rather than continuous costly agent monitoring. Home should expose each queue reason and which child, resource or decision a lead is waiting for. Adaptive scheduling is future intent unless verified implementation evidence establishes otherwise.

**Scheduling acceptance example:** A lead runs two independent investigations in parallel but queues a deployment subgraph behind its required review and exclusive environment owner. When provider budget or measured capacity constrains admission, Home shows that reason and the lead's waiting relationship. The scheduler enforces the limit and reevaluates admission when relevant state changes without keeping an agent in a monitoring loop. Record throughput and accepted outcomes before claiming the scheduling choice improved performance; this scenario is not a shipped capability claim.

Give each worker a compact assignment: parent objective, bounded scope, owned resources, relevant context version, acceptance evidence and reporting destination. Inspect existing ownership and reuse suitable agents or runs; use a fresh run of an existing graph or a new graph when the work calls for it. Avoid repeated discovery of unchanged ownership and duplicate workers. Child graphs must retain recorded parent run/node lineage and their returned child run identity.

Ownership prevents overlapping writes, including shared files, environments and other constrained resources. Transfer it explicitly with the candidate, pending work and evidence; naming an owner is a coordination agreement, not a lock. Workers retain their assignment through follow-ups and compaction.

Delivery, acknowledgement, working, turn end, candidate completion and acceptance are distinct states. Independent review must check the actual candidate and required evidence. Integration needs its own acceptance: individually passing branches do not establish that the combined result works. Evidence requirements fit the artifact, including documents, designs and business outcomes.

**Acceptance example:** Two specialists work on disjoint areas while a lead coordinates. A correction returns to the existing owner. A verifier checks candidate B; an earlier pass for A cannot accept B. A worker ending its turn with no usable evidence leaves acceptance pending. The lead reports what remains unverified.

## 4. Knowledge is durable, layered and bounded

Separate enduring user preferences and shared procedures, project/business facts, role context, current assignments and historical evidence. Knowledge needs sources, versions, freshness and uncertainty. Preserve superseded revisions and unresolved disagreements. An agent report is a proposal until its support is checked; a source link alone does not prove the claim follows from it.

A documenter/curator maintains decisions, verified discoveries and useful briefs, with independent review of meaningful changes. This is a knowledge responsibility, not a requirement for an always-active agent in every project. Leads need outcomes and risks; specialists need relevant implementation detail; verifiers need the candidate and evidence. Keep deeper sources accessible and omissions explicit rather than claiming perfect retrieval.

Use compact stable role briefs and relevant deltas. Routine timestamps, provenance, deduplication and rollups belong in the runtime. Avoid making every worker rewrite status tables, transcripts and result files or continually poll peers. Prefer cheap native events and bounded reads; wake models when their judgment is useful.

**Acceptance example:** A replacement worker receives the current constraint and its source, plus the exact assignment. An expired essential fact is flagged. A curator proposes a correction without erasing the old snapshot; review checks support. Compaction retains the objective, decisions, constraints, failed approaches and open work, with pointers to original evidence.

## 5. Shared defaults must have honest version boundaries

The useful coordination behavior should ship by default across supported providers, including Claude and Codex. Shared skill, MCP guidance and graph briefs must agree without copying a long contract into every prompt. Provider differences and unavailable capabilities must be visible.

Distinguish source revision, bundled revision, installed availability, session-loaded context, published update, delivered update and acknowledgement of an exact version. Updating a repository file or installed skill does not prove an existing session loaded it. Context changes should reach affected workers through a draft-safe channel, with bounded updates and explicit processing evidence where available. If that channel is absent, record the pending update and limitation.

**Acceptance example:** A lead publishes version 4. Home can show version 4 available and an agent's version 3 acknowledgement without claiming the agent is current. A subsequent exact-version acknowledgement is recorded only after processing. The same task does not get conflicting reporting rules depending on provider entry point.

## 6. Show work and uncertainty truthfully

Show each agent's current task, recent tool/file activity and relevant graph progress using inexpensive native hooks or bounded native event/transcript readers. Distinguish observed events from agent reports, native timestamps from observation times, and successful outcomes from merely received tool results. Visibility means actions and evidence, not private reasoning.

Waiting for a dependency, a user decision, permission, capacity or compaction should be legible when observable. Missing telemetry means unknown, not idle. Per-agent and per-graph progress and ETA should state their basis, freshness and confidence. A count such as “2 of 5 review gates passed” can describe observed milestones; it is not a provider completion percentage. Never fabricate numeric completion when the provider supplies none. ETA may be a clearly labeled estimate supported by comparable history, or simply unavailable.

**Acceptance example:** An agent shows “editing parser.ts,” its source and observation time; another shows a recorded dependency wait. A graph displays accepted stages and pending review. With inadequate history, ETA says “Not enough history.” An unobserved compaction or silent session is not assigned an invented status or percentage.

Future estimation must distinguish a truthful countdown from learning better forecasts through daily use. Preserve original forecast timestamps, finish ranges/sources, revisions/reasons and actual outcomes; refreshing never resets the countdown. Measured elapsed stays distinct from predicted remaining time, and missed forecasts show overdue/re-estimating. Calibrate against adequate comparable cohorts, retaining cold-start uncertainty, exceptional/censored outcomes and original forecasts for error scoring. Lead ETA follows dependencies and shared capacity rather than summing parallel branches. The [adaptive ETA roadmap](BUSINESS-OPERATIONS-ROADMAP.md#future-adaptive-eta-and-honest-countdowns) specifies bounded local history, phase evidence and calibration/coverage checks; neither countdown behavior nor learned improvement is claimed shipped.

## 7. Identity stays human-readable and stable

Use stable **Firstname S. — Role** identities, respecting explicit user names. Identity, durable responsibility, current task and provider/session identifiers are separate. Task changes, terminal titles and session replacement should not casually rename a person. Role changes should reflect an explicit assignment, and automatic names should avoid collisions.

**Acceptance example:** “Mira A. — Product Documenter” remains identifiable while her task changes. A user rename wins over an automatic label. A graph node remains linked through its recorded identity, never by matching a display name. An unknown role remains unknown or neutral rather than inferred from a filename.

## 8. Notifications follow responsibility recursively

Routine low-level updates stay visible in the map and history and roll up to the responsible lead. Apply the same rule at every subgraph level. Only escalations requiring human action should interrupt the human by default; a lead should resolve or aggregate what it can within existing authority. A blocked state is still visible even when it does not warrant a human notification.

The user can explicitly follow an agent or graph to override routine notification suppression and can remove that override. Selecting, opening or inspecting a node does **not** subscribe to it. Preserve notification preferences and deduplicate events. Missing hierarchy is a provenance gap, not permission to invent a manager or silently lose an actionable escalation.

**Acceptance example:** A specialist in a child-of-child graph finishes a routine check. Its map/history updates and the relevant lead receives the rollup; the human receives no toast. A decision outside authorized scope reaches the human with concise context and a proposed next step. Explicitly following that specialist enables the selected updates; merely inspecting it does not.

This target refines the older broad severity-based notification description in [Design principles](DESIGN_PRINCIPLES.md). The [notification policy implementation report](reviews/0913/notification-policy-implementation.md) now records source/test support for recursive quiet routing and persisted Auto / Follow / Quiet settings, with 160 tests across nine focused suites. This is partial implementation evidence: Home controls and coordinator activity presentation remain unwired; questions are not reliably classified as lead-answerable versus human-required, so questions, permissions and unresolved failures surface conservatively. The bounded renderer notification audit history is not persisted (existing graph history is). No running-app or packaged-app behavior was tested by that task. These limits leave the full acceptance example above unverified.

## 9. Clear requests cause action within continuing authority

A clear feature request should trigger concrete work, not repeated acknowledgement or an offer to start. User scope, decisions and permissions persist across turns and delegation. Continue authorized work, including steps necessarily implied by the request, while asking only for material missing information or a real approval boundary. Higher-priority runtime rules still apply, including explicit authorization requirements for messages to people.

Leads, graphs, roles, memory and tool descriptions cannot invent authority, widen the user's scope or impose redundant approval ceremonies. Report blockers and the actual reason for a required decision. Human controls for inspection, steering, pausing, stopping and taking over must remain available; explain what has stopped and what is still running.

**Acceptance example:** “Document the whole philosophy” produces the document and its reviewable evidence within the agreed ownership. It does not become another permission question, a notifications-only note, a code change or an installation. A delegated child inherits the same boundary.

## 10. Cross-project coordination has recorded provenance

Show directed message relationships across projects with sender, recipient, concise intent, time and delivery evidence. Keep delegation/review intent distinct from the transport outcome. Explicit acknowledgements and replies need their own recorded relationships. Delivery does not prove reading, acceptance or work starting; an arrow does not establish managerial authority or an execution dependency.

**Acceptance example:** A project lead requests a bounded finding from another project's owner. The map exposes the recorded direction and intent, with full text inspectable. “Delivered” remains distinct from “acknowledged.” A missing reply stays unknown; unrecorded historical conversations do not become inferred arrows.

## 11. Useful by default at 80–100 agents

The experience should work out of the box at the user's 80–100-agent scale with low attention, context, CPU and I/O overhead. Bound concurrency and history reads, mount expensive views lazily, coalesce routine updates and avoid a model call or process launch for every tool event. Retain meaningful density without forcing the user to manage a wall of sessions. Preserve fast typing, terminal attachment and intervention while work streams in the background.

**Acceptance example:** Exercise mixed active, waiting and quiet agents while typing, switching terminals, panning, resizing and surfacing a human-required escalation. Record fleet composition, real versus simulated activity, input/attachment latency and resource cost. A 98-node simulated map is useful evidence but does not prove responsiveness of 98 live providers. Do not invent a latency target or claim the benchmark passed without measurements.

Future UI direction includes a slightly taller global status bar with compact, always-visible per-subscription/account indicators and details on inspection. Show real usage/quota/reset, measured throughput and active/queued workers where supported; keep subscription allowance, tokens/sec and local concurrency distinct, and unknown data unknown. Label estimated sustainable throughput and show it only with supporting evidence. The capacity researcher owns the feasibility contract. The linked business operations roadmap specifies the acceptance scenario; this is neither a shipped claim nor a current dogfood release blocker.

Those gauges should form a compact, readable instrument cluster with a coherent restrained palette, excellent typography and spacing, accessible contrast and reduced-motion alternatives. Motion conveys real state or change; units, ranges, freshness and unknown capacity stay legible. Avoid literal cockpit clutter, decorative fake gauges and endless flashing. **Future acceptance example:** A glance distinguishes measured throughput from remaining allowance and an unknown capacity; inspecting a gauge reveals its evidence. A verified project milestone gets brief meaningful feedback, while an idle fleet earns no celebratory treatment. Controls remain stable and direct, and reduced motion preserves the same information. Visual and behavioral acceptance requires implementation evidence.

## 12. The product reaches beyond development

Workspace should support research, design, content, operations and operating a business/SaaS as well as software delivery. Work is organized around outcomes and accountable workflows; a repository diff is one artifact type. Business claims need sourced, fresh observations and appropriate verification. The user retains control over publication, spending and other external actions within the actual authorization model.

Evolving roles and parallel conversation branches with a lead are intended directions. Branches should retain their parent objective, separate context snapshots and ownership, exchange relevant deltas and visibly converge without losing decisions or duplicating owners. A role label alone is not a working business integration or autonomous operating capability.

Business integrations must serve agents for awareness and supported execution as well as Home. The same scoped event/state feeds should carry source and freshness to both. Leads receive relevant business summaries; specialists receive bounded evidence and tools. The [business operations roadmap](BUSINESS-OPERATIONS-ROADMAP.md) defines future integration domains, shared typed read/action capabilities, role-scoped credentials outside prompts, continuing user authorization and spend/action boundaries, receipts, safe retries, audit and post-action verification. Its intended loop is signal → accountable lead → deduplicated graph → verified action → business outcome. Read availability never implies write support, and an observed outcome does not establish causality. This is long-term direction, separate from the current dogfood release and not a source feature claim.

**Acceptance example:** Two lead conversation branches explore pricing research and onboarding design against the same authorized business objective. Their sources, responsibilities and decisions remain distinct until an explicit synthesis. This is a future acceptance scenario, not a claim that these branches or a complete SaaS operating loop ship today.

## Evidence and implementation boundaries

Snapshot: 2026-09-13. These are repository documents and worker/reviewer reports, used as evidence only. They are not newly executed checks, and live work can supersede them. This documentation change does not certify the running app.

| Area | Evidence available at documentation time | Limit / unresolved acceptance |
| --- | --- | --- |
| Home and spatial console | [Home](HORMESIS-HOME.md) reports Founder 129 packaged smoke, dock/camera preservation and a simulated 98-agent fleet. | Not a full live-fleet benchmark or proof of every draft/navigation scenario. [Console report](reviews/0913/console-console.md) is in progress and records missing live coordinator lineage and insufficient ETA history. |
| Coordination and acceptance | [Layered contract](reviews/0913/LAYERED-COORDINATION-CONTRACT.md) defines intended roles, entry points and overhead. [Acceptance plan](PLAN-GRAPH-ACCEPTANCE-2026-09-12.md) specifies candidate-bound review and integration. | Neither establishes complete runtime supervision, acceptance or recursive notification routing. |
| Tool/file activity | [Telemetry report](reviews/0913/console-telemetry.md) reports bounded readers, 11 focused tests and read-only checks against six native files. | Author evidence; live Home rendering unproved there. Whole-project static checks have reported blockers. Missing events and opaque results remain uncertain. |
| Stable identity | [Identity report](reviews/0913/console-identity.md) reports source implementation and 179 tests. | Mocked persistence/lifecycle evidence; live UI/provider proof and adapter forwarding remained integration work in that report. |
| Memory and context | [Memory foundation](MEMORY-FOUNDATION.md) describes reviewed revisions, role snapshots and deterministic service coverage; [context plan](PLAN-CONTEXT-PIPELINE-2026-09-12.md) records retrieval/compaction goals. | No optimal-context or live accuracy claim; no implicitly scheduled curator. Layered contract reports no automatic checkpoint polling or response piggybacking. |
| Shared guidance | [Implementation report](reviews/0913/instruction-contract-implementation.md) and [coverage review](reviews/0913/WORKSPACE-SKILL-COVERAGE-REVIEW.md) document source/installation paths and gaps. | [Independent revision-2 review](reviews/0913/instruction-contract-review.md) records FAIL for composer reply safety, MCP inconsistency and overbroad confirmation defaults. Revisions require fresh review; installation is not session loading. |
| Messaging and notifications | [Home](HORMESIS-HOME.md) describes recorded receipts, reply links and transport uncertainty. [Notification policy report](reviews/0913/notification-policy-implementation.md) records recursive quiet routing, persisted Auto / Follow / Quiet settings and 160 tests across nine focused suites. [Agent mail design](DESIGN-101-AGENT-MAIL.md) proposes cheap mail and evidence-based completion. | Notification evidence is source/tests, not a running-app test. Home controls and coordinator activity presentation remain unwired; lead-answerable versus human-required questions are not reliably distinguished and surface conservatively. Renderer notification audit history is bounded and not persisted; graph history remains persisted. Mail design remains a proposal. |
| Wider product direction | [Business workspace plan](PLAN-BUSINESS-WORKSPACE.md) and [interactive graphs roadmap](PLAN-INTERACTIVE-AGENT-GRAPHS.md) describe end-to-end outcomes and human intervention. | Complete SaaS operation, evolving role workflows and parallel lead conversation branches remain intended direction. |

## Reviewer checklist

Record pass, fail or unverified for each scenario, with candidate/build identity, provider, evidence source and relevant limitations. Do not mark unexercised behavior passed.

- [ ] Home exposes project/graph/subgraph containment and recorded leads; unknown hierarchy is labeled, with discoverable domain entry points.
- [ ] A persistent left sidebar anchors generous object-first work; contextual inspection preserves place/drafts. Native polish, accessibility, keyboard-friendly direct manipulation and progressive complexity avoid landing-page headers, giant titles, nested dashboards, decorative card grids and duplicated navigation.
- [ ] The actual Hormesis Workspace brand is the obvious clickable and keyboard-accessible Home destination, with no redundant Home sidebar line or oversized generic Home icon.
- [ ] Hover/press/selection feedback is responsive; meaningful animation preserves spatial continuity and makes interaction/activity immediately legible. Keyboard access and reduced-motion equivalents preserve information, focus and drafts.
- [ ] Semantic motion distinguishes native active work, recorded handoff, verified stage completion, blocker resolution, waiting, idle and selection; finite events do not replay on polling. Static equivalents preserve meaning, camera/layout remain stable and fleet overhead is measured.
- [ ] Opening/closing agents, graphs, inspectors and panels uses short reversible spatial transitions with immediate interaction and reduced-motion equivalents; origin/destination and context stay clear without delayed controls, terminal remount/refit storms or camera drift.
- [ ] App-wide open/close/switch/expand/select coverage is recorded per surface/action, including interruption/reversal and latest intent; native OS behavior remains distinct, and no isolated transition pass is promoted to complete rollout acceptance.
- [ ] All motion feels fast/snappy and never gates input or work; timing ranges are calibrated targets, not guarantees. Reversals do not queue, drag/resize follows the pointer without easing lag, and reduced-motion/low-end/fleet checks guard against terminal reflow per animation frame, overshoot and cinematic lag.
- [ ] Wheel zoom, drag pan/cursors, selection, camera and resizable side-terminal drafts survive updates and navigation; attachment is measured and background work never steals focus.
- [ ] Dense information stays readable; colors and motion carry meaning; full messages are inspectable without giant overlays or a card inventory.
- [ ] Independent specialists have scoped ownership; suitable existing work is reused; handoffs and child lineage are recorded; integration checks the exact candidate independently.
- [ ] Leads explicitly choose parallel versus queued subgraphs using dependencies, measured capacity/throughput, provider budgets and resource ownership; Home exposes queue reasons and lead waits, and deterministic scheduling enforces limits. Adaptive behavior needs implementation evidence.
- [ ] Durable knowledge has sources, freshness, uncertainty and version history; scoped role briefs expose omissions and avoid repeated status/context overhead.
- [ ] Provider guidance agrees; source, installed, available, loaded and acknowledged versions are distinguished; existing drafts survive context updates.
- [ ] Current task, tool/file activity, waits and observable compaction have provenance; progress/ETA disclose evidence and confidence and never fabricate provider percentages.
- [ ] Stable person/role identity respects user names through task and session changes.
- [ ] Nested routine updates roll up without human interruption; human-required escalations surface; explicit follow overrides work and inspection never subscribes.
- [ ] Clear requests progress within persistent scope; no role invents authority or redundant approvals; human intervention controls remain effective.
- [ ] Cross-project arrows show recorded intent/direction/delivery, with acknowledgement separate and no inferred authority.
- [ ] 80–100-agent responsiveness and costs are measured with fixture/live limits stated; future business workflows and lead branches are not labeled shipped.
- [ ] Future business integrations serve agents and Home through shared scoped signals and explicit supported actions, with authorization, credential boundaries, receipts and verified outcomes; roadmap examples are not presented as current capabilities.

## Anti-patterns to reject

- Calling every finished turn a success, or reusing a review after its candidate changed.
- Manufacturing hierarchy from titles, dependencies from message traffic, or acknowledgement from delivery.
- Using inspection as a notification subscription, escalating every worker update, or hiding a real human-required blocker.
- Moving the camera, stealing focus or typing updates into a user's draft to make coordination look active.
- Showing invented percent complete, precise unsupported ETAs, or “idle” because telemetry is missing.
- Replacing human names with volatile task labels; overriding user names or inferring roles without an assignment.
- Launching duplicate workers, overwriting another owner's changes, or keeping agents busy with repetitive reporting.
- Treating a source edit, unit test, installed skill or simulated fleet as proof of integrated live behavior.
- Turning this philosophy into a long duplicate prompt, or presenting planned business autonomy and branching as shipped features.
