import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

/**
 * Source-level guard (F4c): in a SECONDARY Workspace instance (a customer
 * demo) no transcript-history surface may read outside the instance's
 * registered project folders — a demo must never show the founder's real
 * conversations.
 *
 * Every module that reads a history root — ~/.claude/projects (or an account
 * profile's projects), ~/.codex/sessions — must either apply the scope
 * (services/history-scope.ts: inHistoryScope / claudeFolderMayBeInScope /
 * historyIsScoped) or be allowlisted with the reason it cannot leak history.
 * A new history surface fails here until it does one or the other.
 *
 * ADDING AN ALLOWLIST ENTRY IS A DECISION, NOT A FIX (as in windows-paths.guard).
 */

const REPO = resolve('.')
const ROOTS = ['src/main', 'src/shared', 'src/preload', 'mcp-server'].map((d) => resolve(d))

/** Reads a transcript-history root. */
const HISTORY_ROOT = /claudeProjectsRoots\(|projectsDirFor\(|['"]projects['"]\)|['"]\.codex['"],\s*['"]sessions['"]|\bSESSIONS_DIR\b|\bPROJECTS_DIR\b|defaultCodexSessionsDir\(/
/** Applies the scope. */
const SCOPED = /inHistoryScope\(|claudeFolderMayBeInScope\(|historyIsScoped\(/

const ALLOW: Record<string, string> = {
  'src/main/services/history-scope.ts': 'The scope itself.',
  'src/main/services/accounts/codex-capacity.ts':
    'Account-global quota only: CodexHomeTail returns sanitized rate-limit percentages, resets and credits; no conversations, prompts, cwd or session identity are exposed.',
  'src/main/services/accounts/profiles.ts': 'Defines where each account profile keeps its projects (the roots); reads no transcript.',
  'src/main/services/accounts/discover-host.ts':
    'Account discovery for the Accounts panel, which a secondary hides; importing is refused there (assertPrimaryForGlobalWrite).',
  'src/main/services/accounts/switch.ts':
    'A move (686 r6) looks for THIS instance\'s own pane\'s conversation, by its session id, in the target account\'s project folders (names only, read before anything is copied) and refuses when any is there; shows no history list.',
  'src/main/services/accounts/conversation-locator.ts':
    'Looks up only the transcripts of THIS instance\'s own agent panes (account-truth-host), by their own session ids, to tell which account a pane really runs on; shows no history list.',
  'src/main/services/pty-manager.ts':
    'Restores only the explicit session id in THIS instance’s own resume launch command, before its PTY starts; shows no history list.',
  'src/main/services/tab-store.ts':
    'ensureSessionResumableFromCwd for THIS instance\'s own panes when restoring them; shows no history.',
  'src/main/services/agent-gc-host.ts':
    'ensureSessionResumableFromCwd for THIS instance\'s own panes when the budget decides whether they can sleep; shows no history (same call and argument shape as tab-store\'s allowlisted use).',
  'src/main/services/codex-approval-evidence.ts':
    'Reads approval reviews of a Codex session THIS instance\'s pane is running, by that session id; shows no history list.',
  'src/main/services/accounts/login-renew.ts':
    '730: reads ONE transcript, the session Workspace itself started in its own Settings sign-in pane (`claude --session-id <fresh id> /login`), by that id, for /login\'s result; shows no history list (Settings hides accounts in a secondary instance).',
  'src/main/services/resources/ledger-live.ts':
    'Only hands the roots to resources/ledger-host.ts, which drops every out-of-scope conversation (inHistoryScope) before anything is shown.',
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

const readers = () =>
  ROOTS.flatMap((r) => sources(r))
    .map((p) => relative(REPO, p).split('\\').join('/'))
    .filter((rel) => HISTORY_ROOT.test(readFileSync(join(REPO, rel), 'utf8')))

describe('transcript history is scoped in a secondary instance (F4c)', () => {
  it('every module that reads a history root applies the scope, or is allowlisted with a reason', () => {
    const unscoped = readers().filter((rel) => !(rel in ALLOW) && !SCOPED.test(readFileSync(join(REPO, rel), 'utf8')))
    expect(unscoped).toEqual([])
  })

  it('the known history surfaces are among the scoped ones (a refactor cannot silently drop one)', () => {
    const scoped = readers().filter((rel) => SCOPED.test(readFileSync(join(REPO, rel), 'utf8')))
    for (const surface of [
      'src/main/services/claude-stats.ts',
      'src/main/services/claude-discovery.ts',
      'src/main/services/conversation-tail.ts',
      'src/main/services/codex-discovery.ts',
      'src/main/services/resources/ledger-host.ts',
    ]) expect(scoped).toContain(surface)
  })

  it('every allowlist entry still reads a history root (no stale exemptions)', () => {
    const r = readers()
    expect(Object.keys(ALLOW).filter((rel) => rel !== 'src/main/services/history-scope.ts' && !r.includes(rel))).toEqual([])
  })
})
