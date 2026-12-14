import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

/**
 * Source-level guard: a SECONDARY Workspace instance (a customer demo beside
 * the founder's app, F4) must never write the founder's SHARED config —
 * ~/.claude.json, ~/.claude/**, ~/.claude-accounts/**, CLAUDE_CONFIG_DIR,
 * ~/.codex/**, ~/.agents/**.
 *
 * F4 r1 gated only the boot installers; Verifier F found the same writers one
 * click away in the demo's own UI (Settings "Install into Claude/Codex", the
 * plan-usage toggle, account create/provision/move). The fix is a chokepoint
 * INSIDE each writer — `assertPrimaryForGlobalWrite(...)` (services/instance.ts)
 * — so every caller, present or future, goes through it. This guard keeps it so:
 *
 *   1. each registered writer calls the gate before its first write;
 *   2. any other file that names a shared config location AND writes to disk
 *      fails, until it is either routed through a registered (gated) writer or
 *      allowlisted with the reason it is not a shared-config write.
 *
 * ADDING AN ALLOWLIST ENTRY IS A DECISION, NOT A FIX — the reason is what a
 * reviewer reads before letting the next one in (as in windows-paths.guard).
 */

const REPO = resolve('.')
const ROOTS = ['src/main', 'src/shared', 'src/preload', 'mcp-server'].map((d) => resolve(d))
const GATE = 'assertPrimaryForGlobalWrite('

/** file → the writer functions in it that must open with the gate. */
const GATED_WRITERS: Record<string, string[]> = {
  'src/main/services/claude-config.ts': ['export async function installIntoClaude('],
  'src/main/services/claude-statusline.ts': ['export function enableStatusLine(', 'export function disableStatusLine('],
  'src/main/services/codex-config.ts': ['export async function installIntoCodex('],
  'src/main/services/antigravity-config.ts': ['export async function installIntoAntigravity(', 'export async function removeFromAntigravity('],
  'src/main/services/codex-hooks.ts': ['export async function installCodexHooks('],
  'src/main/services/claude-skill-sync.ts': ['export function syncClaudeSkill('],
  'src/main/services/accounts/profiles.ts': ['  create(rawLabel: unknown): AccountProfile {'],
  'src/main/services/accounts/provision.ts': ['export function carryClaudeDefaults(', 'export async function provisionClaudeProfile('],
  'src/main/services/accounts/switch.ts': ['export async function switchAccount('],
  // 545: folder trust before spawn, and its undo.
  'src/main/services/accounts/folder-trust.ts': ['export function markClaudeFolderTrusted(', 'export async function removeWrittenFolderTrust('],
  // 577: the same for Codex's one key.
  'src/main/services/accounts/codex-folder-trust.ts': ['export function markCodexFolderTrusted(', 'export function unmarkCodexFolderTrusted('],
  // 577 r2: the one way each file is written, under the callers' gate and their own.
  'src/main/services/accounts/claude-config-file.ts': ['export function replaceFile(', 'export function createConfigFile(', 'export function rewriteClaudeJsonOnce(', 'export async function restoreClaudeJson('],
  // G2b r2: Remove's snapshot restore writes HOME back to before Allow (the rest of that module writes userData only).
  'src/main/services/global-config-consent.ts': ['async function restoreSnapshot('],
  'src/main/services/codex-config-file.ts': ['export function rewriteCodexConfig<T>('],
  // G1b A15: owner-only mode and `.bak` copies for the configs that hold the Workspace key.
  'src/main/services/key-holding-files.ts': ['export function restrictToOwner('],
  // 208: every profile gets the founder's permission allow-list.
  'src/main/services/accounts/permission-sync.ts': ['export function mergeAllowIntoProfile('],
}

/** Files that name a shared location and write, but not shared config — with why. */
const ALLOW: Record<string, string> = {
  'src/main/services/claude-discovery.ts':
    'ensureSessionResumableFromCwd copies a worktree TRANSCRIPT into ~/.claude/projects so `claude --resume` finds it: conversation data, not config, and only after the project-tree provenance check.',
  'src/main/services/context-caps/live.ts':
    'Names ~/.claude only to read the skill path; its writes are its own telemetry/state in userData and the orchestrator INBOX, which a secondary skips (isSecondaryInstance).',
  'src/main/services/accounts/identity.ts':
    'Reads profiles\' .claude.json for identity; its only write is its own fingerprint secret in userData.',
  'src/main/services/accounts/accounts-ipc.ts':
    'The match is AccountStore.rename (a profile LABEL in the userData store). Every shared write it triggers goes through the gated AccountStore.create / provisionClaudeProfile / switchAccount.',
}

const SHARED =
  /['"`]\.claude\.json['"`]|['"`]\.claude['"`]|['"`]\.claude-accounts['"`]|['"`]\.codex['"`]|['"`]\.agents['"`]|['"`]mcp_config\.json['"`]|CODEX_HOME|CLAUDE_CONFIG_DIR|claudeMcpJsonPath\(|DEFAULT_CLAUDE_SETTINGS|accountsRoot\(/
const WRITE = /\b(writeFileSync|writeFile|renameSync|rename|copyFileSync|copyFile|casWrite|mkdirSync|mkdir|symlinkSync|appendFileSync|appendFile|rmSync|rm|unlinkSync|unlink|cpSync)\(/

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

describe('shared global config writers (F4-r2)', () => {
  it('every registered writer opens with the secondary-instance gate, before any write', () => {
    const problems: string[] = []
    for (const [file, fns] of Object.entries(GATED_WRITERS)) {
      const src = readFileSync(join(REPO, file), 'utf8')
      for (const fn of fns) {
        const at = src.indexOf(fn)
        if (at < 0) { problems.push(`${file}: writer "${fn.trim()}" not found (renamed? update GATED_WRITERS)`); continue }
        // The body up to the first write must contain the gate.
        const body = src.slice(at, at + 4000)
        const gate = body.indexOf(GATE)
        const firstWrite = body.search(WRITE)
        if (gate < 0 || (firstWrite >= 0 && firstWrite < gate)) problems.push(`${file}: ${fn.trim()} must call ${GATE}...) before it writes`)
      }
    }
    expect(problems).toEqual([])
  })

  it('no other module both names shared config and writes to disk', () => {
    const offenders = ROOTS.flatMap((r) => sources(r))
      .map((p) => relative(REPO, p).split('\\').join('/'))
      .filter((rel) => !(rel in GATED_WRITERS) && !(rel in ALLOW))
      .filter((rel) => {
        const src = readFileSync(join(REPO, rel), 'utf8')
        return SHARED.test(src) && WRITE.test(src)
      })
    expect(offenders).toEqual([])
  })

  it('every allowlist entry still exists and still needs to be there', () => {
    const stale = Object.keys(ALLOW).filter((rel) => {
      try {
        const src = readFileSync(join(REPO, rel), 'utf8')
        return !(SHARED.test(src) && WRITE.test(src))
      } catch {
        return true
      }
    })
    expect(stale).toEqual([])
  })
})
