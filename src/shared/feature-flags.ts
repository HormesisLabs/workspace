/**
 * Build-time feature flags. `shared/` is bundled into BOTH the main and
 * renderer processes, so a single constant here gates a feature consistently
 * across the process boundary — no runtime plumbing, no main/renderer drift.
 * Flip a value and rebuild to toggle.
 */
export const FEATURES = {
  /**
   * Fleet split-view + in-process subagent viewer:
   *   - chief/worker pane linking (auto-linked on spawn) and "Tile fleet"
   *   - the pane context-menu items + chief/worker badges
   *   - the read-only Subagents view and its HTTP/tile endpoints
   *
   * Off by default until the feature graduates. When false: no fleet UI, no
   * auto-linking on spawn, and the fleet/subagent HTTP endpoints report
   * disabled. Existing persisted fleet membership stays on the leaves (dormant)
   * and reactivates when this is flipped back on.
   */
  fleet: false,

  /** 544: provisional agy integration; founder builds only until the real CLI gate passes. */
  antigravity: false,

  /**
   * 579: OSC 7501, agents reporting their own state (src/main/services/docs/program-status.md). Founder builds first (PM,
   * 5 Nov): about 20 services act on pane state, so it soaks on the founder's fleet before a public build gets it.
   * When false: the query goes unanswered, reports are not read, and no pane reads `hung`.
   */
  programStatus: false,

  /**
   * Licensing + 7-day trial for the direct-sale model (one-time purchase;
   * docs/DECISION-LICENSE-PRICING-2026-07.md). When true: license status is
   * surfaced in Settings → License, and spawning NEW claude/codex panes is
   * blocked after trial expiry until a key is activated. When false (default,
   * pending founder approval of the pricing decision): no trial clock UI, no
   * gating — current builds behave exactly as before. The license service
   * itself is always compiled; only enforcement + UI are gated.
   *
   * ON 2026-07-18 → OFF 2026-09-26: the public launch is a free download with
   * public code (tmp/launch/LAUNCH.md), so no Trial or "Buy a license" may be
   * reachable (PM, first-run track). Founder builds had it off already.
   */
  licensing: false,

  /**
   * The founder's own operating tools: the host governor's and Workspace
   * Health's alarms (toasts), the Health panel's development findings and
   * cleanup actions (disk and lane copies, graphs, handoffs, retire, signing,
   * capacity, widgets, the Context row), Settings → Railway, the MCP/Codex
   * install repair buttons, and the in-pane `/login` intercept.
   *
   * OFF in the public build — a stranger's first boot showed a red "Host
   * overloaded" alarm listing other apps' processes (PM, 26 Sep).
   * founder-build.mjs flips it on. The services behind them keep running; only
   * their surfaces are gated. Multiple Claude accounts moved to `accounts` (302),
   * the Host and Workspace pills to `hostHealth` (381).
   *
   * G1 (3 Dec, public 1.0.6): it also keeps the founder's background actions out of
   * public builds, at their main-process boundary: Time Machine snapshot thinning
   * without automatic cleanup on, every agent from project files (.hormesis/agents,
   * the Secretary included), the checkout's repair script during dependency
   * copying, repository hooks in Workspace's own git calls, lane gate commands,
   * the approval helper's model call by default, and Railway. Full list:
   * host-health-flag.381.guard.test.ts.
   */
  founderTools: false,

  /**
   * Host health (381, founder card 64fc6ac6, 8 Oct: on the feature map as
   * "host health check"): the status bar's Host chip (load, memory and swap,
   * free disk) and Workspace pill with its Health panel.
   *
   * ON in BOTH builds. With `founderTools` off the renderer receives
   * `publicHealthReport` (shared/workspace-health.ts): host load, stuck or
   * waiting agents, terminals and restart fallout in plain words, no path, no
   * action that deletes, and no alarm toast. No extra sampling: the governor's
   * 30 s sample and the one-minute Health check already ran in every build.
   */
  hostHealth: true,

  /**
   * Multiple Claude accounts (302, founder 3 Oct: on the feature list and the
   * landing page): Settings → Accounts (add, list, sign in, remove), the
   * status-bar account chips and their panel, the per-agent account chip on
   * Home, the pane menu's move to another account (resume there), and the
   * "Enable usage" entry to Claude plan usage (the statusLine's own rate-limit
   * readings, nothing else).
   *
   * ON in BOTH builds. It never reads a credential: an account is a config
   * directory the official CLI is pointed at (CLAUDE_CONFIG_DIR) and signed in
   * by the CLI's own `/login` (tmp/next191/302-accounts-public/AUDIT.md).
   * Independent of `founderTools` and of `hostHealth` (381).
   */
  accounts: true,

  /**
   * The workspace TASK system: the tasks table's CRUD, the `workspace.tasks.*`
   * MCP tools, PLAN.md → tasks sync in main, and the timeline's task lane.
   *
   * OFF: the human's verdict is that it does not earn its space, and an unused
   * surface costs credibility at launch. The evidence agreed — of 114 rows, 58
   * were PLAN.md echoes created automatically, 34 were agent escalations that
   * had sat in `todo` since nothing renders them, and exactly 1 was created by
   * a human. The kanban that would have shown them (WorkPanel / TasksPanel) is
   * already unreachable: nothing mounts it.
   *
   * `escalate` is the deliberate exception and stays available — see the
   * comment at /api/tasks/escalate. Nothing is dropped from the database:
   * flipping this back on restores every row.
   */
  tasks: false,

  /**
   * The Daily log: its view, the sidebar/palette entries that open it, its IPC
   * channels and the `workspace.daily.add` MCP tool.
   *
   * OFF for the same reason, with a blunter number behind it: the daily_todos
   * table has ZERO rows. The feature has never been used once.
   */
  daily: false,

  /**
   * Agent graphs: declarative orchestration of Claude/Codex panes with
   * dependency edges, verifier nodes and a retry-then-escalate gate.
   *
   * OFF until the execution model is proven against real work. When false:
   * the `workspace.graph.*` MCP tools are not registered, the /api/graph/*
   * endpoints report disabled, the agent-graph view kind is not registered,
   * and the stop-hook handoff in api-server returns immediately — so the
   * build behaves exactly as it did before any of this existed.
   *
   * Nodes are ordinary CLI panes on the human's SUBSCRIPTION, never API
   * calls: a twelve-node graph that fans out and retries costs the same as
   * one idle agent. That is the reason the engine observes completion via
   * the Stop hook instead of awaiting a response.
   */
  agentGraphs: false,

  /**
   * The Memory view's human entry points: the project's "Memory" sidebar row
   * and any open Memory tab in the command palette.
   *
   * OFF: the human's verdict (25 Sep 2026) is that it is not being used. Only
   * the ENTRY POINTS are gated — the Memory view and its registration, the
   * memory service and the `workspace.memory` MCP tool stay, because agents
   * still use them. A Memory tab restored from a saved layout is closed at
   * boot (tab-store retireMemoryViewPanes) rather than shown with no way back.
   */
  memoryUi: false,

  /**
   * The providers' OFFICIAL marks (280): the Claude Spark and the OpenAI Blossom, from their press/brand kits, byte for
   * byte, in place of the neutral ✦ / ◆ glyphs and the Cl/Cx tiles. The ◇ "unknown provider" glyph stays either way.
   *
   * OFF until BOTH companies' written permission is on file: Anthropic's trademark guidelines and OpenAI's brand page
   * both require it for logo use in a third-party app. docs/legal/PROVIDER-MARKS.md is that record, and
   * provider-marks.guard.test.ts fails if this is true while either permission line there still reads "none".
   */
  officialProviderMarks: false,

  /**
   * Agent reports (lane 338, founder-approved 5 Oct): `workspace.reports.publish`, the Reports view, the
   * status-bar highlight strip and the quiet arrival card. Off turns off the API, the IPC push and every
   * entry point; stored reports stay in userData/reports.json.
   */
  reports: true,

  /**
   * Monitors (lane 338 v2, founder-approved 5 Oct): Workspace runs a project's approved
   * `.hormesis/monitors/` scripts on a schedule — no agent — and publishes their cards into
   * Reports. Needs `reports`. Off stops the scheduler; state stays in userData/monitors/.
   */
  monitors: true,

  /**
   * Project Pulse (360): the threads board (Home header chip, pop-out card, `project-pulse` tab), the
   * `workspace.threads.*` MCP tools and /api/pulse, stall detection with its `[pulse]` lead lines and Needs-you items,
   * and the 09:00 / 17:30 digest. A `thread` field on other calls is ignored while off.
   *
   * OFF in the public build; founder-build.mjs flips it on (PM, 7 Oct: founder builds first, the release278 soak and
   * the founder's own use are its runtime evidence). Nothing is stored or started while off.
   */
  projectPulse: false,

  /**
   * Workspace link (529): this Workspace linked with another one on the founder's own machines (a Mac and a Windows
   * PC first) over his own SSH: pairing with a one-time code and a six-word check on both screens, messages to the
   * other machine's agents with receipts, typed there by its own draft-safe queueInput (src/main/services/link/).
   * Cross-machine messages carry no authority: approve, stage, merge, ship and secrets refuse what they shape.
   *
   * OFF in the public build; founder-build.mjs flips it on (brief: founder builds only). While off: no link key is
   * minted, no gateway socket or pipe is opened, the link routes answer 404 and the MCP tools say it is off.
   */
  workspaceLink: false,

  /**
   * 726's typed resume after a sign-in recovery (src/main/services/login-stop-host.ts `resumeStopped`): once a folder's
   * sign-in works again, every pane it stopped with nothing queued gets one labelled "carry on" line through the inbox,
   * kept once per stop in `<userData>/login-resume-v1.json`.
   *
   * OFF in 354 (PM, 30 Nov): its delivery bookkeeping failed the 353 RC review (a retry can be lost or bound to the wrong
   * conversation: tmp/next191/release353/REVIEW-INTERACTIONS-CODEX.md). ON from 355 (PM, 1 Dec): the 726 RC353 r3 fixes and
   * the integration fix passed Codex (tmp/next191/726-login-resume/REVIEW-RC353-R3.md, REVIEW-INTEGRATION.md). When false the
   * recovery is 685's: at the edge (folder expired → works) each pane on it gets its own waiting messages retried, and
   * nothing is typed; the ledger file is never read or written. The rest of 726 stays on either way (reviewer pick and
   * placement off expired folders, "sign-in expired" in capacity and accounts.list, the transcript fields).
   */
  loginAutoResume: true,

  /**
   * L1 (3 Dec, founder: "agents should be woken up if they have a message; otherwise they shouldn't be checking in a
   * loop"): the idle clock reads only real work (`shared/work-activity.ts` `agentWorkClockAt`): a SessionStart wake-poll
   * re-post (every 230 s) no longer resets it, and a Claude run without hooks no longer falls back to its footer repaints.
   *
   * OFF in every build (PM addendum 1): the budget sweep logs `[budget] idle-clock shadow …` (which panes the old and
   * the new clock would let sleep, and what still keeps each) and Health raises `idle-not-sleeping` either way. The PM
   * switches it on after reading about an hour of that log on the founder's app. When false the 618 clock is used.
   */
  idleClockV2: false,
} as const
