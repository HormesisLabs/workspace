# Antigravity (`agy`) Support on Linux Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable, verify, and complete Milestone 1 Antigravity (`agy`) support on Linux so users can launch, see, direct, and resume `agy` panes from the UI and give `agy` agents Workspace's MCP tools and skill through the consent flow.

**Architecture:** Build directly on the existing provisional `antigravity` plumbing (~48 files) behind `FEATURES.antigravity`. First flip the flag and verify/fix the real `agy` 1.5.18 Linux contract (`pane.log`, `ps comm=`, TUI prompt/composer, `transcript.jsonl`), then add consent-gated MCP (`~/.gemini/config/mcp_config.json`) and shared skill (`~/.agents/skills/hormesis-workspace`) management mirroring `codex-config.ts`, and finally wire UI launch surfaces and fix renderer provider-counting assumptions.

**Tech Stack:** TypeScript, Electron 42, React 18, Vitest, Node 22 (for unit tests per `docs/linux-port-baseline.md`), `agy` CLI 1.5.18.

**Spec:** `docs/superpowers/specs/2026-12-06-antigravity-linux-support-design.md`

## Global Constraints

- Linux target (Gentoo x86_64, `agy` 1.5.18 at `/usr/bin/agy -> ../../opt/google/antigravity-cli/antigravity`); macOS and Windows behavior must not regress.
- Run Vitest with an isolated `HOME` (never read or modify real `~/.gemini`, `~/.claude`, `~/.codex`, or `~/.agents`), and use Node 22 for unit tests when `better-sqlite3` is rebuilt for Node.
- Pass `--use-mock-keychain` whenever launching Electron in a test.
- Prove every regression test RED on the original code before implementing the fix, then prove it GREEN.
- Use synthetic names and sample credentials in all fixtures; never put real people, keys, or credentials in tests.
- Every shared-config writer must open with `assertPrimaryForGlobalWrite(...)` and be registered in `src/main/global-config-writers.guard.test.ts`.
- Sign off every commit with `git commit -s` (DCO).

## Review Focus

- **Malformed or non-object `~/.gemini/config/mcp_config.json`**: invalid JSON or non-object `mcpServers` must never crash boot or clobber the user's file; report `status: 'error'` and leave the file untouched.
- **Unrelated MCP servers in `mcp_config.json`**: installing, updating, or removing `hormesis-workspace` must preserve every other key in `mcpServers` and any top-level keys byte-for-byte in structure.
- **Shared `~/.agents/skills/hormesis-workspace` ownership**: when both Codex and Antigravity are present, removing or declining one must not break the other; when only Antigravity is present (no Codex), the skill must still be installed on Allow and removed on Remove.
- **Linux `ps -o comm=` for symlinked `/usr/bin/agy`**: process detection must match both `agy` and `antigravity` (truncated to 15 chars on Linux procps if needed) without false-matching unrelated binaries like `agy-helper`.
- **Non-Claude/non-Codex provider in renderer counters**: `antigravity` panes must never be miscounted as `claude` in the status bar (`statusbar-v2-model.ts`) or lumped into Claude account chips (`AccountChips.tsx`), and must be included in sidebar idle/group roll-ups (`idle-roll-up.ts`, `WorkspaceLayout.tsx`).

---

### Task 1: Branch Setup and Enable `FEATURES.antigravity`

**Files:**
- Modify: `src/shared/feature-flags.ts:21-23`
- Modify: `mcp-server/tool-features.ts:69-74`
- Modify: `src/main/services/mcp-founder-boundary.q1.test.ts:21-29`
- Test: `src/main/services/mcp-founder-boundary.q1.test.ts`, `src/main/services/mcp-public-tools.408.guard.test.ts`

**Interfaces:**
- Consumes: none.
- Produces: `FEATURES.antigravity === true` in `src/shared/feature-flags.ts`; `'antigravity'` removed from `PUBLIC_OFF_FEATURES` in `mcp-server/tool-features.ts`.

- [ ] **Step 1: Create feature branch and commit the design spec**

```bash
git checkout -b feat/linux-antigravity-support
git add docs/superpowers/specs/2026-12-06-antigravity-linux-support-design.md docs/superpowers/plans/2026-12-06-antigravity-linux-support.md
git commit -s -m "docs: add Linux Antigravity support Milestone 1 design and plan"
```

- [ ] **Step 2: Run existing feature-flag guard tests to establish baseline**

Run: `HOME="$(mktemp -d)" npx vitest run src/main/services/mcp-founder-boundary.q1.test.ts src/main/services/mcp-public-tools.408.guard.test.ts`
Expected: PASS (currently asserts `antigravity` is off in public builds).

- [ ] **Step 3: Update test expectation first (RED) in `src/main/services/mcp-founder-boundary.q1.test.ts`**

Update the `flippedOn` assertion on line 25 to expect `['founderTools', 'agentGraphs', 'projectPulse', 'officialProviderMarks', 'workspaceLink']` (without `'antigravity'`) and add an explicit assertion `expect(PUBLIC.antigravity).toBe(true)`.

- [ ] **Step 4: Run test to verify it fails (RED)**

Run: `HOME="$(mktemp -d)" npx vitest run src/main/services/mcp-founder-boundary.q1.test.ts`
Expected: FAIL (`expected false to be true` for `PUBLIC.antigravity`).

- [ ] **Step 5: Flip `FEATURES.antigravity` to `true` and update `PUBLIC_OFF_FEATURES`**

- In `src/shared/feature-flags.ts`: change `antigravity: false` to `antigravity: true` and update its comment.
- In `mcp-server/tool-features.ts`: remove `'antigravity'` from `PUBLIC_OFF_FEATURES`.

- [ ] **Step 6: Run tests and MCP build to verify GREEN**

Run: `npm run build:mcp && HOME="$(mktemp -d)" npx vitest run src/main/services/mcp-founder-boundary.q1.test.ts src/main/services/mcp-public-tools.408.guard.test.ts && npm run test:mcp`
Expected: PASS across all tests.

- [ ] **Step 7: Commit**

```bash
git add src/shared/feature-flags.ts mcp-server/tool-features.ts src/main/services/mcp-founder-boundary.q1.test.ts
git commit -s -m "feat(antigravity): enable FEATURES.antigravity by default"
```

---

### Task 2: Real `agy` 1.5.18 Linux Contract Verification & Runtime Fixes

**Files:**
- Modify (as needed by real-binary findings): `src/main/services/antigravity.ts`
- Modify: `src/main/services/claude-discovery.ts:611-615`
- Modify: `src/main/services/agent-adapters/antigravity.ts:4-12`
- Modify: `src/test/fixtures/fake-agy.mjs`
- Test: `src/main/services/antigravity.544.test.ts` (or existing `antigravity` test files under `src/main/services/`)

**Interfaces:**
- Consumes: `FEATURES.antigravity === true` from Task 1.
- Produces: verified `discoverAntigravity(...)`, `antigravityPromptReady(...)`, `antigravityComposer(...)`, `extractAntigravityMessage(...)`, `AGENT_COMM.antigravity` matching both `agy` and `antigravity` on Linux, and documented finding on whether `agy` 1.5.18 forwards `PANE_ROUTE_ENV_VARS` to stdio MCP servers.

- [ ] **Step 1: Human-in-the-loop live verification of `agy` 1.5.18 on Linux**

In a fresh temp folder (`mktemp -d`) using the user's signed-in session (never reading credentials or old conversations), verify:
1. `agy --log-file "$TMP/pane.log"` log lines for conversation creation and workspace dir (compare against `antigravity.ts:83-85`).
2. `ps -axo pid=,comm=` for a running `agy` process (confirm whether Linux reports `agy` or `antigravity`).
3. Interactive empty composer screen vs. permission/trust prompt (compare against `antigravityPromptReady` and `antigravityComposer` in `antigravity.ts:48-64`).
4. `agy --conversation <uuid>` resume behavior and `transcript.jsonl` `USER_INPUT` / `PLANNER_RESPONSE` shape.
5. Whether a stdio MCP server configured in `mcp_config.json` receives `HORMESIS_PANE_ID` / `HORMESIS_API_PORT` from the PTY environment.

Record sanitized findings (no tokens/secrets) in a brief note before editing code.

- [ ] **Step 2: Write failing regression tests for Linux `ps comm=` (`antigravity` symlink target) and any 1.5.18 contract drift found in Step 1**

Add tests in the existing `antigravity` / `claude-discovery` test suite asserting:
- `AGENT_COMM.antigravity` matches `agy`, `/usr/bin/agy`, `antigravity`, and `/opt/google/antigravity-cli/antigravity`, and rejects `agy-helper` or `my-antigravity-tool`.
- `antigravityAdapter.matchProcess` matches both `agy` and `/opt/google/antigravity-cli/antigravity`.
- `discoverAntigravity`, `antigravityPromptReady`, `antigravityComposer`, and `extractAntigravityMessage` match the exact sanitized 1.5.18 formats captured in Step 1.

- [ ] **Step 3: Run tests to verify RED**

Run: `HOME="$(mktemp -d)" npx vitest run src/main/services/*antigravity* src/main/services/*claude-discovery*`
Expected: FAIL on the new `antigravity` comm test and any 1.5.18 drift tests.

- [ ] **Step 4: Implement minimal fixes in `claude-discovery.ts`, `agent-adapters/antigravity.ts`, `antigravity.ts`, and `fake-agy.mjs`**

- Update `AGENT_COMM.antigravity` in `src/main/services/claude-discovery.ts:613` to `/(^|\/)(?:agy|antigravity)(\s|$)/`.
- Update `antigravityAdapter.matchProcess` in `src/main/services/agent-adapters/antigravity.ts:8` to match `agy` or `antigravity` (with optional Windows suffix).
- Apply any `pane.log` / prompt / transcript adjustments needed from Step 1 to `src/main/services/antigravity.ts` and mirror them in `src/test/fixtures/fake-agy.mjs`.

- [ ] **Step 5: Run tests to verify GREEN**

Run: `HOME="$(mktemp -d)" npx vitest run src/main/services/*antigravity* src/main/services/*claude-discovery*`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/main/services/claude-discovery.ts src/main/services/agent-adapters/antigravity.ts src/main/services/antigravity.ts src/test/fixtures/fake-agy.mjs src/main/services/*antigravity*.test.ts
git commit -s -m "fix(antigravity): match Linux binary name and verify agy 1.5.18 contract"
```

---

### Task 3: Antigravity MCP & Shared Skill Installer (`antigravity-config.ts`)

**Files:**
- Create: `src/main/services/antigravity-config.ts`
- Create: `src/main/services/antigravity-config.test.ts`
- Modify: `src/main/global-config-writers.guard.test.ts:31-70`

**Interfaces:**
- Consumes: `assertPrimaryForGlobalWrite` (`instance.ts`), `resolveNodeCommand` / `mcpServerCommand` (`mcp-server-entry.ts`), `getApiKeyPath` (`api-auth.ts`), `syncClaudeSkill` / `removeClaudeSkill` (`claude-skill-sync.ts`), `backupConfigFile` (`config-backup.ts`), `rewriteFileAtomic` (`settings-atomic-write.ts`), `restrictIfKeyed` (`key-holding-files.ts`), `getAvailability` (`agent-adapters/index.ts`).
- Produces:
  - `antigravityConfigTargets(): { mcpConfig: string; skill: string }` (`~/.gemini/config/mcp_config.json` and `~/.agents/skills/hormesis-workspace`)
  - `isAntigravityPresent(): Promise<boolean>`
  - `installIntoAntigravity(opts?: { force?: boolean }): Promise<AntigravityInstallReport>`
  - `removeFromAntigravity(opts?: { keepSharedSkill?: boolean }): Promise<{ mcp: { status: MergeStatus; message?: string }; skill?: { status: MergeStatus; message?: string } }>`
  - `getAntigravityInstallStatus(): Promise<{ present: boolean; mcpConfigured: boolean; skillConfigured: boolean }>`

- [ ] **Step 1: Write failing tests in `src/main/services/antigravity-config.test.ts`**

Using an isolated temp `HOME` and temp `userData`, assert:
1. `installIntoAntigravity()` writes `mcpServers['hormesis-workspace']` (`command`, `args`, `env`, `disabled: false`) to `~/.gemini/config/mcp_config.json` with mode `0600` (when keyed), creates a backup in `userData`, and installs `~/.agents/skills/hormesis-workspace/SKILL.md`.
2. Re-running `installIntoAntigravity()` is idempotent (`mcp.status === 'unchanged'`).
3. Existing unrelated entries in `mcpServers` and top-level keys in `mcp_config.json` are preserved untouched.
4. Malformed JSON or non-object `mcpServers` in `mcp_config.json` returns `mcp.status === 'error'` and does not overwrite the file.
5. `removeFromAntigravity()` removes only `mcpServers['hormesis-workspace']`, preserves other servers, and removes `~/.agents/skills/hormesis-workspace` unless `keepSharedSkill: true` is passed (for when Codex still owns it).
6. Secondary instance (`assertPrimaryForGlobalWrite`) blocks writes.

- [ ] **Step 2: Run test to verify RED**

Run: `HOME="$(mktemp -d)" npx vitest run src/main/services/antigravity-config.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/main/services/antigravity-config.ts` and update `global-config-writers.guard.test.ts`**

- Implement the exported interface above in `src/main/services/antigravity-config.ts`, opening `installIntoAntigravity` and `removeFromAntigravity` with `assertPrimaryForGlobalWrite(...)` (mirroring `codex-config.ts` and `claude-config.ts`).
- Register `'src/main/services/antigravity-config.ts': ['export async function installIntoAntigravity(', 'export async function removeFromAntigravity(']` in `GATED_WRITERS` in `src/main/global-config-writers.guard.test.ts`, and include `\.gemini` / `mcp_config\.json` in `SHARED` (adding allowlist entries only if existing read-only files like `antigravity.ts` trigger a false positive — verify first).

- [ ] **Step 4: Run tests and guard test to verify GREEN**

Run: `HOME="$(mktemp -d)" npx vitest run src/main/services/antigravity-config.test.ts src/main/global-config-writers.guard.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/services/antigravity-config.ts src/main/services/antigravity-config.test.ts src/main/global-config-writers.guard.test.ts
git commit -s -m "feat(antigravity): add consent-gated MCP and skill installer"
```

---

### Task 4: Wire Antigravity into Global Config Consent & Consent UI

**Files:**
- Modify: `src/shared/global-config-consent.ts`
- Modify: `src/main/services/global-config-consent.ts`
- Modify: `src/main/services/codex-config.ts` (only if `removeFromCodex` needs `keepSharedSkill` when Antigravity is still covered)
- Modify: `src/renderer/components/onboarding/GlobalConfigConsent.tsx`
- Modify: `src/renderer/components/onboarding/ConsentUpdateDialog.tsx`
- Test: `src/main/services/global-config-consent.antigravity.test.ts`, existing `global-config-consent*.test.ts`

**Interfaces:**
- Consumes: `antigravityConfigTargets`, `isAntigravityPresent`, `installIntoAntigravity`, `removeFromAntigravity`, `getAntigravityInstallStatus` from Task 3.
- Produces: `ConsentProvider = 'claude' | 'codex' | 'antigravity'`, `GlobalConfigConsentState.antigravityPresent?: boolean`, `describeGlobalConfigChanges()` listing `~/.gemini/config/mcp_config.json` and `~/.agents/skills/hormesis-workspace` when `antigravity` is present, and `grantGlobalConfigConsent` / `removeWorkspaceConfig` installing and restoring Antigravity cleanly.

- [ ] **Step 1: Write failing tests in `src/main/services/global-config-consent.antigravity.test.ts`**

Using an isolated `HOME` and `userData`:
1. When `agy` is available (and Codex is not), `describeGlobalConfigChanges()` includes `~/.gemini/config/mcp_config.json` and `~/.agents/skills/hormesis-workspace`.
2. Before Allow, neither file is touched.
3. On Allow, both files are written and snapshot-recorded.
4. On Remove, `~/.gemini/config/mcp_config.json` and `~/.agents/skills/hormesis-workspace` are restored to their pre-Allow state (deleted if they didn't exist before, or original contents restored if they did).
5. When an existing Claude-only Allow is on record and `agy` is installed later, `getGlobalConfigConsentState()` reports `uncovered: ['antigravity']` and `askUpdate: true` without touching `~/.gemini/config/mcp_config.json`.
6. When both Codex and Antigravity are present, `~/.agents/skills/hormesis-workspace` appears once in `describeGlobalConfigChanges()` (no duplicate path rows).

- [ ] **Step 2: Run test to verify RED**

Run: `HOME="$(mktemp -d)" npx vitest run src/main/services/global-config-consent.antigravity.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `src/shared/global-config-consent.ts`, `src/main/services/global-config-consent.ts`, and consent UI components**

- Extend `ConsentProvider` to `'claude' | 'codex' | 'antigravity'`, update `PROVIDER_NAME` (`antigravity: 'Antigravity'`) and `CLI_NAME` (`antigravity: 'Antigravity'`), and format 3-item lists cleanly in `providerNames()` (`"Claude, Codex and Antigravity"`).
- Add `antigravityPresent` to `GlobalConfigConsentState` and wire `antigravity` into `describeGlobalConfigChanges`, snapshot capture/restore, `installAll`, `removeWorkspaceConfig`, `uncovered` detection, and `cli` availability lookup in `src/main/services/global-config-consent.ts`.
- Update `GlobalConfigConsent.tsx` and `ConsentUpdateDialog.tsx` so newly discovered `antigravity` shows up alongside Claude/Codex in the consent status and update prompt.

- [ ] **Step 4: Run all consent tests to verify GREEN**

Run: `HOME="$(mktemp -d)" npx vitest run src/main/services/global-config-consent*.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/global-config-consent.ts src/main/services/global-config-consent.ts src/main/services/global-config-consent.antigravity.test.ts src/renderer/components/onboarding/GlobalConfigConsent.tsx src/renderer/components/onboarding/ConsentUpdateDialog.tsx
git commit -s -m "feat(antigravity): integrate Antigravity into global config consent flow"
```

---

### Task 5: UI Entry Points to Spawn Antigravity Panes

**Files:**
- Modify: `src/renderer/components/terminal/TerminalGrid.tsx`
- Modify: `src/renderer/components/terminal/TerminalTabs.tsx`
- Modify: `src/renderer/components/terminal/TerminalPane.tsx:2952`
- Modify: `src/renderer/components/terminal/PaneRestoring.tsx:8`
- Modify: `src/renderer/components/onboarding/OnboardingWizard.tsx`
- Modify: `src/renderer/App.tsx` (onboarding `start: 'antigravity'` handler)
- Modify: `src/renderer/layouts/WorkspaceLayout.tsx` (any remaining `'claude' | 'codex'` spawn/resume union)
- Test: `src/renderer/components/onboarding/OnboardingWizard.test.tsx`, `src/renderer/components/terminal/TerminalGrid.antigravity.test.tsx` (new)

**Interfaces:**
- Consumes: `FEATURES.antigravity === true` (Task 1), `useAgentAvailable('antigravity')`, `paneKind: 'antigravity'`.
- Produces: UI buttons/menu items to launch an Antigravity pane in EmptyTerminalState (`New Antigravity`), TerminalTabs (`New` and `Split` menus), and OnboardingWizard (`Start Antigravity`, CLI detection list), plus `PaneCliMissing` and `PaneRestoring` supporting `paneKind === 'antigravity'`.

- [ ] **Step 1: Write failing renderer tests**

- In `src/renderer/components/onboarding/OnboardingWizard.test.tsx`: add a test where only `antigravity` is found on PATH, verifying **Start Antigravity** renders as the primary focused button and calls `finish({ domainId, start: 'antigravity' })`.
- Create `src/renderer/components/terminal/TerminalGrid.antigravity.test.tsx`: assert `EmptyTerminalState` renders **New Antigravity** (enabled when `agy` is available, disabled with `"Antigravity CLI not found on PATH"` when unavailable) and clicking it calls `createTab('antigravity')` / `onNewAntigravity`.

- [ ] **Step 2: Run tests to verify RED**

Run: `HOME="$(mktemp -d)" npx vitest run src/renderer/components/onboarding/OnboardingWizard.test.tsx src/renderer/components/terminal/TerminalGrid.antigravity.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Wire Antigravity into `TerminalGrid.tsx`, `TerminalTabs.tsx`, `TerminalPane.tsx`, `PaneRestoring.tsx`, `OnboardingWizard.tsx`, `App.tsx`, and `WorkspaceLayout.tsx`**

- `TerminalGrid.tsx`: handle `paneKind === 'antigravity'` in `createTab` / `splitPane` (`autoCommand: 'agy'`), wire `onNewAntigravity={() => createTab('antigravity')}`, and add **New Antigravity** button in `EmptyTerminalState` using `useAgentAvailable('antigravity')`.
- `TerminalTabs.tsx`: add **Antigravity** to the new-tab and split-right / split-down menus using `useAgentAvailable('antigravity')`.
- `TerminalPane.tsx:2952`: render `<PaneCliMissing sessionId={sessionId} />` when `paneKind === 'antigravity'` as well.
- `PaneRestoring.tsx:8`: treat `paneKind === 'antigravity'` as `'agent'`.
- `OnboardingWizard.tsx` & `App.tsx`: include `'antigravity'` in CLI detection (`['claude', 'codex', 'antigravity']`), `Start` props, **Start Antigravity** button (primary if neither Claude nor Codex is installed), and `App.tsx` finish handler spawning an `antigravity` pane in the dock.

- [ ] **Step 4: Run tests to verify GREEN**

Run: `HOME="$(mktemp -d)" npx vitest run src/renderer/components/onboarding/OnboardingWizard.test.tsx src/renderer/components/terminal/TerminalGrid.antigravity.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/components/terminal/TerminalGrid.tsx src/renderer/components/terminal/TerminalTabs.tsx src/renderer/components/terminal/TerminalPane.tsx src/renderer/components/terminal/PaneRestoring.tsx src/renderer/components/onboarding/OnboardingWizard.tsx src/renderer/components/onboarding/OnboardingWizard.test.tsx src/renderer/components/terminal/TerminalGrid.antigravity.test.tsx src/renderer/App.tsx src/renderer/layouts/WorkspaceLayout.tsx
git commit -s -m "feat(antigravity): add UI entry points for launching Antigravity panes"
```

---

### Task 6: Fix Renderer Provider Accounting & Full Verification

**Files:**
- Modify: `src/renderer/components/sidebar/idle-roll-up.ts:17`
- Modify: `src/renderer/layouts/WorkspaceLayout.tsx:2450,2693,2696`
- Modify: `src/renderer/components/shared/statusbar-v2-model.ts:186`
- Modify: `src/renderer/components/shared/AccountChips.tsx:257`
- Test: `src/renderer/components/shared/statusbar-v2-model.antigravity.test.ts` (new), `src/renderer/views/home/antigravity.544.test.tsx`

**Interfaces:**
- Consumes: `paneKind === 'antigravity'` and `provider === 'antigravity'` from Tasks 1–5.
- Produces: accurate sidebar roll-ups, status bar provider counts (without miscounting `antigravity` as `claude`), and Claude account chips excluding `antigravity`.

- [ ] **Step 1: Write failing tests in `src/renderer/components/shared/statusbar-v2-model.antigravity.test.ts`**

Assert:
1. A live `antigravity` pane is NOT counted in `claude` count in `statusbar-v2-model.ts`.
2. `idle-roll-up.ts` includes `paneKind === 'antigravity'` leaves alongside `claude` and `codex`.
3. `AccountChips` does not attribute `provider: 'antigravity'` rows to a Claude account folder.

- [ ] **Step 2: Run test to verify RED**

Run: `HOME="$(mktemp -d)" npx vitest run src/renderer/components/shared/statusbar-v2-model.antigravity.test.ts`
Expected: FAIL.

- [ ] **Step 3: Fix provider filters in `idle-roll-up.ts`, `WorkspaceLayout.tsx`, `statusbar-v2-model.ts`, and `AccountChips.tsx`**

- Use `isAgentKind(l.paneKind)` (from `src/shared/splitTree.ts`) in `idle-roll-up.ts` and `WorkspaceLayout.tsx:2450,2693,2696`.
- In `statusbar-v2-model.ts`: branch explicitly on `r.provider === 'codex'`, `r.provider === 'antigravity'`, and `r.provider === 'claude'` instead of `else claude++`.
- In `AccountChips.tsx:257`: filter `r.provider === 'claude'` (or `r.provider !== 'codex' && r.provider !== 'antigravity'`) when computing Claude account agents.

- [ ] **Step 4: Run verification suite**

Run:
```bash
npm run typecheck
npm run build:mcp
npm run test:mcp
HOME="$(mktemp -d)" npx vitest run \
  src/main/global-config-writers.guard.test.ts \
  src/main/services/mcp-founder-boundary.q1.test.ts \
  src/main/services/mcp-public-tools.408.guard.test.ts \
  src/main/services/antigravity-config.test.ts \
  src/main/services/global-config-consent.antigravity.test.ts \
  src/main/services/*antigravity*.test.ts \
  src/renderer/views/home/antigravity.544.test.tsx \
  src/renderer/components/onboarding/OnboardingWizard.test.tsx \
  src/renderer/components/terminal/TerminalGrid.antigravity.test.tsx \
  src/renderer/components/shared/statusbar-v2-model.antigravity.test.ts
```
Expected: All PASS, `typecheck` PASS, `test:mcp` PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/components/sidebar/idle-roll-up.ts src/renderer/layouts/WorkspaceLayout.tsx src/renderer/components/shared/statusbar-v2-model.ts src/renderer/components/shared/AccountChips.tsx src/renderer/components/shared/statusbar-v2-model.antigravity.test.ts
git commit -s -m "fix(antigravity): include Antigravity in sidebar rollups and stop miscounting as Claude"
```
