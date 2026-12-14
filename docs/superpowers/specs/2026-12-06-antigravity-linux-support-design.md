# Antigravity (`agy`) Support on Linux — Milestone 1 Design

## Intent & Why

Hormesis Workspace is being ported to Linux (baseline recorded in `docs/linux-port-baseline.md`). The goal of this milestone is to make Google Antigravity CLI (`agy`) a usable, first-class agent alongside Claude Code and Codex in Workspace on Linux: you can see `agy` agents on the Home map and in the UI, launch and resume them from the UI, direct them from Workspace, and let `agy` agents use Workspace's MCP tools to coordinate work.

Workspace 1.0.6 already contains a substantial provisional `antigravity` implementation across ~48 files, gated behind `FEATURES.antigravity: false` in `src/shared/feature-flags.ts`. That provisional code was never verified against a real `agy` binary, has no UI buttons to start an `agy` pane, and does not register Workspace's MCP server or skill for `agy`.

## Goals

1. **Enable and verify the core `agy` runtime loop on Linux (`agy` 1.5.18 at `/usr/bin/agy`)**:
   - Turn `FEATURES.antigravity` on and update any feature-flag boundary tests that currently assert `antigravity` is off in public builds.
   - Verify and fix the real-binary contract in `src/main/services/antigravity.ts`, `pty-manager.ts`, and `claude-discovery.ts`:
     - `--log-file` conversation ID & workspace discovery (`pane.log` format on `agy` 1.5.18).
     - Process and foreground detection on Linux (noting `/usr/bin/agy` symlinks to `/opt/google/antigravity-cli/antigravity` and Linux `ps -o comm=` behavior).
     - Prompt readiness (`antigravityPromptReady`) and composer/draft detection (`antigravityComposer`) against the live `agy` TUI.
     - Guarded `queueInput` delivery and exact `agy --conversation <uuid>` resume after sleep/restart.
     - `extractAntigravityMessage` against real `transcript.jsonl` entries (`USER_INPUT` / `PLANNER_RESPONSE`).
2. **UI entry points & provider visibility**:
   - Add Antigravity wherever the UI lets you start a Claude or Codex pane:
     - Empty-pane chooser (`src/renderer/components/terminal/TerminalGrid.tsx`: **New Antigravity** button, disabled with tooltip when `agy` is unavailable).
     - Tab bar / split / context menus and command palette (everywhere "New Claude" / "New Codex" appear).
     - Onboarding wizard (`src/renderer/components/onboarding/OnboardingWizard.tsx`: detect `agy`, show **Start Antigravity**, include in CLI check list).
   - Fix renderer components that currently assume every non-Codex agent is Claude so `agy` panes display and count accurately:
     - `src/renderer/components/sidebar/idle-roll-up.ts` (include `paneKind === 'antigravity'`).
     - `src/renderer/components/shared/statusbar-v2-model.ts` (do not count `antigravity` as `claude`).
     - `src/renderer/components/shared/AccountChips.tsx` (do not lump `antigravity` panes into Claude account chips).
     - Verify Home map cards, provider marks, and docked terminal rendering with `FEATURES.antigravity: true`.
3. **Workspace MCP & skill wiring for `agy` (with full consent & clean removal)**:
   - Create `src/main/services/antigravity-config.ts` modeled on `codex-config.ts` / `claude-config.ts`:
     - Manage `mcpServers['hormesis-workspace']` in `~/.gemini/config/mcp_config.json` (the exact file written by `agy mcp add`, JSON format `{ "mcpServers": { "hormesis-workspace": { "command": ..., "args": [...], "env": { ... }, "disabled": false } } }`).
     - Preserve all other keys/servers in `mcp_config.json`, back up before writing, write atomically with `0600` mode when holding `HORMESIS_API_KEY`, and remove cleanly on `removeFromAntigravity()`.
     - Verify whether `agy` forwards pane-routing env vars (`PANE_ROUTE_ENV_VARS`, e.g., `HORMESIS_PANE_ID`) from the PTY environment to stdio MCP subprocesses; document and handle accordingly.
     - Sync the Workspace skill into `~/.agents/skills/hormesis-workspace/SKILL.md` when `agy` is present (shared with Codex, since `agy` reads `~/.agents/skills/`), ensuring it is installed even when Codex is absent and only removed when no consenting provider needs it (or on full Remove).
   - Wire `antigravity` into `src/main/services/global-config-consent.ts`, `src/shared/global-config-consent.ts`, `GlobalConfigConsent.tsx`, and `ConsentUpdateDialog.tsx` as a `ConsentProvider` (`'claude' | 'codex' | 'antigravity'`), so Workspace never writes `~/.gemini/config/mcp_config.json` or `~/.agents/skills/` without user consent, and **Remove** restores everything cleanly.
   - Gate every writer with `assertPrimaryForGlobalWrite` and register it in `src/main/global-config-writers.guard.test.ts` (adding `~/.gemini/config/mcp_config.json` / `.gemini` config coverage to the guard).

## Non-Goals (Deferred to Milestone 2)

- **`agy` hooks integration**: hook-driven `Needs you` permission/question cards and stop-hook turn receipts. In Milestone 1, `agy` uses Workspace's existing transcript-growth + screen-watcher fallbacks.
- **Auto-routing & cross-provider review**: `antigravityProviderStatus()` stays `available: false` (explicit user/agent selection only; no automatic review routing).
- **Approval-mode launch flags**: `applyAgentApproval` for `agy` (`--dangerously-skip-permissions` / `--mode`).
- **Usage / quota tracking & multi-account support**: capacity panel gauges, burn rates, or multiple `agy` profiles.
- **Throughput profiling**: `handlers.ts` throughput profile filters for `antigravity` stay excluded for now.
- **General Linux port fixes unrelated to `agy`**: e.g., `cp -c`, `/private/tmp`, GNU `tar`, etc., unless directly blocking `agy` execution or tests.

## Anti-Goals

- **Never touch the user's real `~/.gemini`, `~/.claude`, `~/.codex`, or `~/.agents` in tests or verification scripts** — always use an isolated `HOME` (and `--use-mock-keychain` for Electron tests).
- **Never write to `~/.gemini/config/mcp_config.json` without consent or from a secondary instance** — every write must go through `assertPrimaryForGlobalWrite` and the consent flow.
- **Never clobber unrelated MCP servers or user settings** in `~/.gemini/config/mcp_config.json` or `~/.gemini/antigravity-cli/settings.json`.
- **Never store credentials or read `agy` auth tokens/keyrings**.

## Constraints

- **Platform**: Linux (Gentoo x86_64, Node 22 for unit tests per `docs/linux-port-baseline.md`, Electron 42, `agy` 1.5.18 at `/usr/bin/agy`). Existing macOS/Windows behavior must not regress.
- **Testing discipline**: Prove every regression test RED before fixing, then GREEN. Use synthetic names/credentials in fixtures. Isolated `HOME` in all tests.
- **Commits**: Sign off every commit with `git commit -s` (DCO).

## Decisions & Calls

- **Milestone 1 scope (agreed with user)**: Real-`agy` Linux verification/fixes + UI spawn/visibility + consent-gated MCP & skill wiring; hooks, auto-routing, approval flags, and usage tracking deferred to Milestone 2.
- **Feature flag default (our call)**: Flip `FEATURES.antigravity` from `false` to `true` in `src/shared/feature-flags.ts` so normal dev and source builds have Antigravity enabled without requiring `founder-build.mjs`. Update `mcp-founder-boundary.q1.test.ts` and `mcp-server/tool-features.ts` accordingly.
- **Git branch (our call)**: Branch off `docs/linux-port-baseline` (e.g., `feat/linux-antigravity-support`) so the Linux smoke script and baseline doc are available alongside this work.
- **MCP config mechanism (our call)**: Edit `~/.gemini/config/mcp_config.json` directly via atomic JSON read-modify-write (matching `claude-config.ts`) rather than shelling out to `agy mcp add`, so writes are atomic, testable without spawning `agy`, backed up in `userData`, key-file-permissioned (`0600`), and cleanly reversible.
- **Skill sharing (our call)**: Share `~/.agents/skills/hormesis-workspace/SKILL.md` between Codex and Antigravity rather than duplicating the skill into a separate `.gemini` path, since `agy` natively discovers `~/.agents/skills/`.
- **Automated tests vs. real-`agy` verification split (our call)**: All automated unit/integration tests stay strictly hermetic with an isolated `HOME`, `--use-mock-keychain`, and `fake-agy.mjs` fixtures (never touching the user's real `~/.gemini` or credentials). Verifying the live `agy` 1.5.18 contract (`pane.log` format, TUI prompt/composer, `--conversation` resume, `ps comm=`, and stdio MCP env forwarding) is a separate, explicit human-in-the-loop verification step in a fresh temporary working directory (following `scripts/antigravity-verification.mjs`), whose sanitized findings are then encoded into `fake-agy.mjs` and regression tests.
- **Pane-route env forwarding fallback (our call)**: During live verification, check whether `agy` 1.5.18 forwards `PANE_ROUTE_ENV_VARS` (`HORMESIS_API_PORT`, `HORMESIS_API_KEY_PATH`, `HORMESIS_PANE_ID`, `HORMESIS_PANE_TOKEN_FILE`) from the PTY env to stdio MCP subprocesses. If it does, global `~/.gemini/config/mcp_config.json` covers both attribution and routing. If `agy` scrubs them and has no config pass-through field, check whether `--settings` supports a per-session override; otherwise, document the limitation (primary-only / unattributed MCP calls from `agy`) for Milestone 1 and defer per-pane workarounds to Milestone 2.

## Left to the Builder

- Exact file/helper decomposition inside `antigravity-config.ts` and UI components.
- Locating every remaining UI menu/palette entry that lists Claude & Codex side by side and adding Antigravity consistently.
- Exact test file placement and unit/integration test structure (including fake-agy fixture updates to mirror `agy` 1.5.18 behavior).
- Updating `scripts/linux-smoke.sh` / `scripts/linux-smoke.mjs` or adding a dedicated `agy` smoke check if helpful for end-to-end verification.
