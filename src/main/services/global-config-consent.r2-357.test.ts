import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// R2 (357): folder trust respects the consent answer, and an Allow of an earlier list (1.0.4's, with no version) is asked
// once more. The real consent module, the real folder-trust writers and the real chokepoint (instance.ts), against a
// throwaway HOME and userData; nothing here reads or writes the developer's own ~/.claude, ~/.claude.json or ~/.codex.

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('os') as typeof import('os')
  const home = mkdtempSync(join(tmpdir(), 'hw-r2-home-'))
  const userData = mkdtempSync(join(tmpdir(), 'hw-r2-ud-'))
  process.env.HOME = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  delete process.env.HORMESIS_SECONDARY_INSTANCE
  delete process.env.HORMESIS_E2E
  return { home, userData }
})

vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => env.home }))
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getAppPath: () => process.cwd(), isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./api-auth', () => ({ getApiKeyPath: () => join(env.userData, 'api-key') }))
vi.mock('./mcp-server-entry', async (orig) => ({
  ...(await orig<typeof import('./mcp-server-entry')>()),
  resolveNodeCommand: () => process.execPath,
  mcpServerCommand: () => ({ command: process.execPath, args: [join(env.userData, 'server.js')], env: { HORMESIS_API_KEY: 'k' } }),
}))
vi.mock('./agent-adapters', () => ({ getAvailability: async () => [], probeAvailability: async () => [] })) // G2b r2: the fresh lookup

import * as consent from './global-config-consent'
import { installIntoClaude } from './claude-config'
import { installIntoCodex } from './codex-config'
import { claudeSkillDir, syncClaudeSkill } from './claude-skill-sync'
import { setGlobalConfigConsentProvider } from './instance'
import { backfillFolderTrust, forgetWorkspaceFolder, installFolderTrustSources, prepareFolderTrust } from './accounts/folder-trust'
import { carryClaudeDefaults, provisionClaudeProfile } from './accounts/provision'
import type { AccountProfile } from '../../shared/accounts'
import { createElement, type ComponentType } from 'react'
import { configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

configure({ testIdAttribute: 'data-test' })

const {
  adoptExistingInstall, allowGlobalConfig, declineGlobalConfig, globalConfigConsentState, hasGlobalConfigConsent,
  installGlobalConfigConsentGate, removeWorkspaceConfig, _resetConsentCacheForTests,
} = consent

const claudeJson = () => join(env.home, '.claude.json')
const settingsJson = () => join(env.home, '.claude', 'settings.json')
const codexToml = () => join(env.home, '.codex', 'config.toml')
const recordFile = () => join(env.userData, 'global-config-consent.json')
const ledger = () => join(env.userData, 'folder-trust-written.jsonl')
let work = ''
let project = ''
/** Account folders' `.claude.json` beside the default's, as `claudeConfigFiles` lists them. */
let accountFiles: string[] = []

/** A new launch: the record is read from disk again. */
const relaunch = () => _resetConsentCacheForTests()

/** What starting a Claude and a Codex agent in the project, and the start-up backfill, write. */
function startAgents(cwd = project, claudeFile = claudeJson()): void {
  prepareFolderTrust({ kind: 'claude', cwd, claudeConfigFile: claudeFile })
  prepareFolderTrust({ kind: 'codex', cwd })
  backfillFolderTrust()
}

const readJson = (file: string): Record<string, unknown> => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : {})
const claudeTrusted = (folder = project, file = claudeJson()): boolean =>
  (readJson(file).projects as Record<string, { hasTrustDialogAccepted?: boolean }> | undefined)?.[folder]?.hasTrustDialogAccepted === true
const codexTrusted = (folder = project): boolean => existsSync(codexToml()) && readFileSync(codexToml(), 'utf8').includes(JSON.stringify(folder))
const anyTrust = (): boolean => claudeTrusted() || codexTrusted() || existsSync(ledger())

/** (e) Workspace's hook and MCP entries, written by an earlier Allow, are still in place. */
function hooksAndMcpPresent(): boolean {
  const mcp = (readJson(claudeJson()).mcpServers as Record<string, unknown> | undefined)?.['hormesis-workspace']
  return !!mcp && existsSync(settingsJson()) && readFileSync(settingsJson(), 'utf8').includes('hormesis-workspace-toast')
}

/** A 1.0.4 user: they pressed Allow on 1.0.4's screen (a record with no version), and its entries are in HOME. */
async function as104AllowUser(): Promise<void> {
  writeFileSync(recordFile(), JSON.stringify({ granted: true, at: 1_700_000_000_000, via: 'user' }, null, 2))
  relaunch()
  await installIntoClaude({ withHooks: true })
  relaunch()
}

beforeEach(() => {
  rmSync(env.home, { recursive: true, force: true })
  mkdirSync(join(env.home, '.codex'), { recursive: true })
  for (const f of readdirSync(env.userData)) rmSync(join(env.userData, f), { recursive: true, force: true })
  if (work) rmSync(work, { recursive: true, force: true })
  accountFiles = []
  // Real paths: the trust writers key the folder as the disk spells it (/var → /private/var on macOS).
  work = realpathSync(mkdtempSync(join(env.userData, '..', 'hw-r2-work-')))
  project = join(work, 'project')
  mkdirSync(project)
  writeFileSync(join(env.userData, 'folder-trust-human-projects.jsonl'), `${JSON.stringify({ path: project })}\n`)
  relaunch()
  installGlobalConfigConsentGate()
  installFolderTrustSources({
    projectRoots: () => [project], projectRootOf: () => project,
    humanProjectsFile: () => join(env.userData, 'folder-trust-human-projects.jsonl'),
    claudeConfigFiles: () => [claudeJson(), ...accountFiles], codexConfigFile: codexToml, ledgerFile: ledger,
    madeFolder: () => null, tempRoots: () => [],
    // As folder-trust-host wires it (guarded below). The base had no such member and never read one.
    consented: () => consent.hasFolderTrustConsent(),
  })
})
afterAll(() => {
  installFolderTrustSources(null)
  setGlobalConfigConsentProvider(null)
  rmSync(env.home, { recursive: true, force: true })
  rmSync(env.userData, { recursive: true, force: true })
  if (work) rmSync(work, { recursive: true, force: true })
})

describe('R2 (a): after "Not now", starting an agent writes no trust', () => {
  it('a first-run Not now: no Claude key, no Codex key, no ledger row', () => {
    declineGlobalConfig()
    relaunch()
    startAgents()
    expect(anyTrust()).toBe(false)
  })
})

describe('R2 (b): after Remove, no trust is written', () => {
  it('Allow, then Remove: the next agent start writes none, and the entries are gone', async () => {
    await allowGlobalConfig()
    startAgents()
    expect(claudeTrusted()).toBe(true)
    await removeWorkspaceConfig()
    relaunch()
    startAgents()
    expect(anyTrust()).toBe(false)
  })

  it('an agent started while Remove is still taking keys back writes no key that outlives it', async () => {
    await allowGlobalConfig()
    // An account file whose lock Claude holds: Remove waits on it, retrying, after it has read the ledger.
    const account = join(work, 'account.claude.json')
    const other = join(work, 'other')
    mkdirSync(other)
    writeFileSync(account, JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }))
    writeFileSync(ledger(), `${JSON.stringify({ file: account, folder: project })}\n`)
    mkdirSync(`${account}.lock`)
    const removal = removeWorkspaceConfig()
    const removedDir = join(env.userData, 'global-config-removed')
    const backedUp = () => existsSync(removedDir) && readdirSync(removedDir).some((d) => readdirSync(join(removedDir, d)).some((f) => f.includes('account.claude.json')))
    for (let i = 0; i < 200 && !backedUp(); i++) await new Promise((r) => setTimeout(r, 10))
    expect(backedUp()).toBe(true)
    prepareFolderTrust({ kind: 'claude', cwd: other, claudeConfigFile: claudeJson() })
    rmdirSync(`${account}.lock`)
    expect((await removal).ok).toBe(true)
    expect(claudeTrusted(other)).toBe(false)
    expect(claudeTrusted(project, account)).toBe(false)
    expect(hasGlobalConfigConsent()).toBe(false)
  })
})

describe('R2 (c): a 1.0.4 Allow (no version) is asked once more', () => {
  it('the dialog is asked for, and no trust is written before an answer; the entries keep working', async () => {
    await as104AllowUser()
    startAgents()
    expect(anyTrust()).toBe(false)
    const state = await globalConfigConsentState()
    expect(state).toMatchObject({ answer: 'allowed', earlierAllow: true, askUpdate: true })
    expect(hasGlobalConfigConsent()).toBe(true) // its hooks and MCP entry are still refreshed
    expect(hooksAndMcpPresent()).toBe(true)
  })

  it('Allow: this version is recorded, trust is written, and the dialog is not asked again', async () => {
    await as104AllowUser()
    expect((await allowGlobalConfig()).ok).toBe(true)
    startAgents()
    expect(claudeTrusted()).toBe(true)
    expect(codexTrusted()).toBe(true)
    relaunch()
    const state = await globalConfigConsentState()
    expect(state.askUpdate ?? false).toBe(false)
    expect(state.earlierAllow ?? false).toBe(false)
    expect(JSON.parse(readFileSync(recordFile(), 'utf8')).version).toBe(2)
    expect(hooksAndMcpPresent()).toBe(true)
  })

  it('Not now: nothing is written, what was allowed before stays, and the next launch does not ask again', async () => {
    await as104AllowUser()
    declineGlobalConfig({ update: 2 })
    startAgents()
    expect(anyTrust()).toBe(false)
    relaunch()
    const state = await globalConfigConsentState()
    expect(state.answer).toBe('allowed')
    expect(state.askUpdate).toBe(false)
    expect(hasGlobalConfigConsent()).toBe(true)
    startAgents()
    expect(anyTrust()).toBe(false)
    expect(hooksAndMcpPresent()).toBe(true)
  })

  it('an install adopted from before the consent screen is not this version: asked once, no trust before', async () => {
    setGlobalConfigConsentProvider(() => true)
    await installIntoClaude({ withHooks: true })
    installGlobalConfigConsentGate()
    expect(existsSync(recordFile())).toBe(false)
    expect(await adoptExistingInstall()).toBe(true)
    relaunch()
    startAgents()
    expect(anyTrust()).toBe(false)
    expect(await globalConfigConsentState()).toMatchObject({ answer: 'allowed', earlierAllow: true, askUpdate: true })
    expect(hooksAndMcpPresent()).toBe(true)
  })
})

describe('R2 (d): a fresh install that clicks Allow', () => {
  it('gets trust writes, and is never asked by the update dialog', async () => {
    expect((await globalConfigConsentState()).askUpdate ?? false).toBe(false)
    expect((await allowGlobalConfig()).ok).toBe(true)
    startAgents()
    expect(claudeTrusted()).toBe(true)
    expect(codexTrusted()).toBe(true)
    expect(hooksAndMcpPresent()).toBe(true)
    relaunch()
    const state = await globalConfigConsentState()
    expect(state.answer).toBe('allowed')
    expect(state.askUpdate ?? false).toBe(false)
    expect(JSON.parse(readFileSync(recordFile(), 'utf8')).version).toBe(2)
  })
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Remove waits on this account file, whose lock Claude holds and whose key the ledger says Workspace wrote. */
function removalWaitsOn(): string {
  const account = join(work, 'account.claude.json')
  writeFileSync(account, JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }))
  appendFileSync(ledger(), `${JSON.stringify({ file: account, folder: project })}\n`) // beside the rows Allow wrote
  mkdirSync(`${account}.lock`)
  return account
}

describe('R2 round 2 (Sonnet F2): a trust write waiting on Claude\'s lock reads the answer again at every try', () => {
  it('spawn: a write already retrying when Remove is pressed writes nothing, and adds no ledger row', async () => {
    await allowGlobalConfig()
    const other = join(work, 'other')
    mkdirSync(other)
    const agentFile = join(work, 'agent.claude.json')
    writeFileSync(agentFile, '{}')
    const account = removalWaitsOn()
    mkdirSync(`${agentFile}.lock`)
    prepareFolderTrust({ kind: 'claude', cwd: other, claudeConfigFile: agentFile }) // allowed, busy: retries on a timer
    const removal = removeWorkspaceConfig()
    await sleep(200)
    rmdirSync(`${agentFile}.lock`) // its next try runs while Remove still waits on the other lock
    await sleep(300)
    rmdirSync(`${account}.lock`)
    expect((await removal).ok).toBe(true)
    await sleep(150) // any try still on its timer
    expect(claudeTrusted(other, agentFile)).toBe(false)
    expect(existsSync(ledger()) ? readFileSync(ledger(), 'utf8') : '').not.toContain(other)
    expect(hasGlobalConfigConsent()).toBe(false)
  })

  it('backfill (which Allow now runs): a write already retrying when Remove is pressed writes nothing', async () => {
    await allowGlobalConfig()
    const second = join(work, 'second.claude.json')
    writeFileSync(second, '{}')
    accountFiles = [second]
    const account = removalWaitsOn()
    mkdirSync(`${second}.lock`)
    backfillFolderTrust() // allowed; the second account is busy, so its write retries on a timer
    const removal = removeWorkspaceConfig()
    await sleep(200)
    rmdirSync(`${second}.lock`)
    await sleep(300)
    rmdirSync(`${account}.lock`)
    expect((await removal).ok).toBe(true)
    await sleep(150)
    expect(claudeTrusted(project, second)).toBe(false)
    expect(claudeTrusted(project)).toBe(false)
    expect(existsSync(ledger()) ? readFileSync(ledger(), 'utf8') : '').not.toContain(second)
  })

  it('a write still retrying when the answer stays yes is written as before', async () => {
    await allowGlobalConfig()
    const agentFile = join(work, 'agent.claude.json')
    writeFileSync(agentFile, '{}')
    mkdirSync(`${agentFile}.lock`)
    prepareFolderTrust({ kind: 'claude', cwd: project, claudeConfigFile: agentFile })
    await sleep(120)
    rmdirSync(`${agentFile}.lock`)
    for (let i = 0; i < 100 && !claudeTrusted(project, agentFile); i++) await sleep(20)
    expect(claudeTrusted(project, agentFile)).toBe(true)
    expect(readFileSync(ledger(), 'utf8')).toContain(agentFile)
  })
})

const codexSkill = () => join(env.home, '.agents', 'skills', 'hormesis-workspace', 'SKILL.md')
const snapshotFolder = () => join(env.userData, 'global-config-snapshot')

/** Every `.bak` in HOME, with its bytes. */
function bakFiles(dir = env.home, out: Record<string, string> = {}): Record<string, string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name)
    if (e.isDirectory()) bakFiles(path, out)
    else if (e.name.endsWith('.bak')) out[path] = readFileSync(path, 'utf8')
  }
  return out
}

/** An install from before the consent screen, over the user's own files: Claude's MCP entry, hooks and skill, and Codex's
 *  entry, hooks and skill. The installers of that time left `.bak` copies of the user's files beside them (G2a A7: today's
 *  keep theirs in userData, so those are written here as that version did). Then the boot adopts it. */
async function adoptedInstall(): Promise<Record<string, string>> {
  writeFileSync(claudeJson(), JSON.stringify({ userKey: 'mine' }))
  mkdirSync(join(env.home, '.claude'), { recursive: true })
  writeFileSync(settingsJson(), JSON.stringify({ theme: 'dark' }))
  writeFileSync(codexToml(), 'model = "mine"\n')
  setGlobalConfigConsentProvider(() => true)
  await installIntoClaude({ withHooks: true })
  syncClaudeSkill({ appPath: process.cwd() })
  await installIntoCodex()
  writeFileSync(`${claudeJson()}.bak`, JSON.stringify({ userKey: 'mine' }))
  writeFileSync(`${settingsJson()}.bak`, JSON.stringify({ theme: 'dark' }))
  writeFileSync(`${codexToml()}.bak`, 'model = "mine"\n')
  installGlobalConfigConsentGate()
  expect(existsSync(join(claudeSkillDir(), 'SKILL.md'))).toBe(true)
  expect(existsSync(codexSkill())).toBe(true)
  expect(await adoptExistingInstall()).toBe(true)
  relaunch()
  const baks = bakFiles()
  expect(Object.keys(baks).length).toBeGreaterThan(0)
  return baks
}

/** What Remove must leave: none of Workspace's entries, the user's own keys, and the `.bak` copies as they were. */
function expectRemoved(baks: Record<string, string>): void {
  expect(existsSync(join(claudeSkillDir(), 'SKILL.md'))).toBe(false)
  expect(existsSync(codexSkill())).toBe(false)
  expect(readJson(claudeJson()).userKey).toBe('mine')
  expect((readJson(claudeJson()).mcpServers as Record<string, unknown> | undefined)?.['hormesis-workspace']).toBeUndefined()
  expect(readFileSync(settingsJson(), 'utf8')).not.toContain('hormesis')
  expect(readFileSync(codexToml(), 'utf8')).toContain('model = "mine"')
  expect(readFileSync(codexToml(), 'utf8')).not.toContain('hormesis')
  const hooks = join(env.home, '.codex', 'hooks.json')
  expect(existsSync(hooks) ? readFileSync(hooks, 'utf8') : '').not.toContain('hormesis')
  expect(bakFiles()).toEqual(baks)
  expect(hasGlobalConfigConsent()).toBe(false)
}

describe('R2 round 2 (Sonnet F1): an Allow over an earlier one takes no snapshot, so Remove puts nothing back', () => {
  it('control: an adopted install removed without the new Allow keeps no skill, entry or hook', async () => {
    const baks = await adoptedInstall()
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expectRemoved(baks)
  })

  it('an adopted install that allows in the update dialog, then removes, ends exactly as the control', async () => {
    const baks = await adoptedInstall()
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(JSON.parse(readFileSync(recordFile(), 'utf8')).snapshot).toBeUndefined()
    expect(existsSync(snapshotFolder())).toBe(false)
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expectRemoved(baks)
  })

  it('a fresh install still gets its snapshot, and Remove gives the user\'s files back as they were', async () => {
    writeFileSync(claudeJson(), JSON.stringify({ userKey: 'mine' }))
    mkdirSync(join(env.home, '.claude'), { recursive: true })
    writeFileSync(settingsJson(), JSON.stringify({ theme: 'dark' }))
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(JSON.parse(readFileSync(recordFile(), 'utf8')).snapshot).toBeDefined()
    expect(existsSync(join(claudeSkillDir(), 'SKILL.md'))).toBe(true)
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(existsSync(join(claudeSkillDir(), 'SKILL.md'))).toBe(false)
    expect(readFileSync(claudeJson(), 'utf8')).toBe(JSON.stringify({ userKey: 'mine' }))
    expect(readFileSync(settingsJson(), 'utf8')).toBe(JSON.stringify({ theme: 'dark' }))
    expect(bakFiles()).toEqual({})
  })
})

/** The human's own trust answer on the default account, beside whatever Workspace wrote there. */
function humanTrustOnDefault(folder = project): void {
  const j = readJson(claudeJson())
  writeFileSync(claudeJson(), JSON.stringify({ ...j, projects: { ...(j.projects as object | undefined), [folder]: { hasTrustDialogAccepted: true } } }))
}
const accountDir = () => { const d = join(env.home, '.claude-accounts', 'acct_r2test'); mkdirSync(d, { recursive: true }); return d }
const accountJson = () => join(accountDir(), '.claude.json')
const profile = (): AccountProfile => ({ id: 'acct_r2test', label: 'B', provider: 'claude', configDir: accountDir(), createdAt: 1 }) as AccountProfile
const provisionDeps = () => ({
  defaultClaudeDir: join(env.home, '.claude'), defaultMcpJson: claudeJson(),
  install: async () => ({ mcp: { status: 'skipped' }, hooks: { status: 'skipped' } }),
})

describe('R2 round 2 (Codex 1): trust carried into a Workspace account folder follows the same answer', () => {
  it('a 1.0.4 Allow: provisioning seeds the account\'s first file with no trust, and an agent start there carries none', async () => {
    await as104AllowUser()
    humanTrustOnDefault()
    const report = await provisionClaudeProfile(profile(), provisionDeps())
    expect(report.trustedAdded).toBe(0)
    expect(claudeTrusted(project, accountJson())).toBe(false)
    expect(readJson(accountJson()).mcpServers).toBeTruthy() // the rest of the carry is unchanged
    expect(carryClaudeDefaults(accountDir(), claudeJson()).trusted).toBe(0) // what pty-manager runs before an agent starts there
    expect(claudeTrusted(project, accountJson())).toBe(false)
    expect(existsSync(ledger())).toBe(false)
  })

  it('after the update dialog\'s Not now: still no trust carried', async () => {
    await as104AllowUser()
    humanTrustOnDefault()
    declineGlobalConfig({ update: 2 })
    writeFileSync(accountJson(), '{}')
    expect(carryClaudeDefaults(accountDir(), claudeJson()).trusted).toBe(0)
    expect(claudeTrusted(project, accountJson())).toBe(false)
  })

  it('an Allow of this list carries it, on the undo ledger, and Remove takes it back', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const own = join(work, 'own')
    mkdirSync(own)
    humanTrustOnDefault(own)
    await provisionClaudeProfile(profile(), provisionDeps())
    expect(claudeTrusted(own, accountJson())).toBe(true)
    expect(readFileSync(ledger(), 'utf8')).toContain(JSON.stringify({ file: accountJson(), folder: own }))
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expect(claudeTrusted(own, accountJson())).toBe(false)
    expect(claudeTrusted(own)).toBe(true) // the human's own answer on the default account stays
  })

  it('a carry already waiting on the account\'s busy lock when Remove is pressed writes no trust', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    humanTrustOnDefault()
    writeFileSync(accountJson(), '{}')
    const account = removalWaitsOn()
    mkdirSync(`${accountJson()}.lock`)
    expect(carryClaudeDefaults(accountDir(), claudeJson()).trusted).toBe(0) // allowed, busy: retries on a timer
    const removal = removeWorkspaceConfig()
    await sleep(200)
    rmdirSync(`${accountJson()}.lock`) // its next try runs while Remove still waits on the other lock
    await sleep(300)
    rmdirSync(`${account}.lock`)
    expect((await removal).ok).toBe(true)
    await sleep(150)
    expect(claudeTrusted(project, accountJson())).toBe(false)
  })
})

describe('R2 round 2 (Codex 3): the update question is asked once, and a stale answer changes nothing', () => {
  it('Esc, or a quit with the dialog open: the next launch does not ask; trust stays off; Settings still allows', async () => {
    await as104AllowUser()
    expect(await consent.claimConsentUpdate()).toBe(true)
    relaunch() // no answer was given
    expect(await consent.claimConsentUpdate()).toBe(false)
    startAgents()
    expect(anyTrust()).toBe(false)
    expect(await globalConfigConsentState()).toMatchObject({ answer: 'allowed', earlierAllow: true })
    expect((await allowGlobalConfig()).ok).toBe(true) // Settings → Claude & Codex: Allow, no question attached
    startAgents()
    expect(claudeTrusted()).toBe(true)
  })

  it('two windows asking at once: only one shows it', async () => {
    await as104AllowUser()
    const shown = await Promise.all([consent.claimConsentUpdate(), consent.claimConsentUpdate(), consent.claimConsentUpdate()])
    expect(shown.filter(Boolean)).toHaveLength(1)
  })

  it('an install adopted on this boot is claimed once its adoption has finished', async () => {
    setGlobalConfigConsentProvider(() => true)
    await installIntoClaude({ withHooks: true })
    installGlobalConfigConsentGate()
    const adopted = adoptExistingInstall()
    try {
      expect(await consent.claimConsentUpdate()).toBe(true)
    } finally {
      await adopted // never left running into the next test
    }
  })

  it('a stale Not now after an Allow (another window) keeps the Allow, its version and its snapshot', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const before = readFileSync(recordFile(), 'utf8')
    expect(JSON.parse(before).snapshot).toBeDefined()
    expect(declineGlobalConfig()).toMatchObject({ ok: false, stale: true })
    expect(declineGlobalConfig({ update: 2 })).toMatchObject({ ok: false, stale: true })
    expect(readFileSync(recordFile(), 'utf8')).toBe(before)
    expect(hasGlobalConfigConsent()).toBe(true)
  })

  it('an update answer given for another list version, or after the question was answered, is rejected', async () => {
    await as104AllowUser()
    expect(declineGlobalConfig({ update: 1 })).toMatchObject({ ok: false, stale: true })
    expect(await allowGlobalConfig({ update: 3 })).toMatchObject({ ok: false, stale: true })
    expect((await globalConfigConsentState()).askUpdate).toBe(true)
    expect(declineGlobalConfig({ update: 2 })).toMatchObject({ ok: true })
    expect(await allowGlobalConfig({ update: 2 })).toMatchObject({ ok: false, stale: true }) // Not now already answered it
    startAgents()
    expect(anyTrust()).toBe(false)
  })
})

describe('R2 round 2 (Codex 5): Remove records "no" before it starts, and an undo needs no Allow', () => {
  it('a Remove stopped halfway (a busy lock, then a quit): the record on disk already says no', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const account = removalWaitsOn()
    const removal = removeWorkspaceConfig()
    await sleep(100)
    relaunch() // what the next launch reads
    expect(hasGlobalConfigConsent()).toBe(false)
    expect(consent.hasFolderTrustConsent()).toBe(false)
    rmdirSync(`${account}.lock`)
    expect((await removal).ok).toBe(true)
  })

  it('Remove after a Not now, with Workspace\'s entries still there: they go, and no Allow is ever written', async () => {
    setGlobalConfigConsentProvider(() => true)
    await installIntoClaude({ withHooks: true })
    installGlobalConfigConsentGate()
    expect(declineGlobalConfig()).toMatchObject({ ok: true })
    const removal = removeWorkspaceConfig()
    expect(JSON.parse(readFileSync(recordFile(), 'utf8')).granted).toBe(false) // before the first await
    expect(hasGlobalConfigConsent()).toBe(false)
    expect((await removal).ok).toBe(true)
    expect((readJson(claudeJson()).mcpServers as Record<string, unknown> | undefined)?.['hormesis-workspace']).toBeUndefined()
    expect(readFileSync(settingsJson(), 'utf8')).not.toContain('hormesis-workspace-toast')
  })

  it('a removed tree\'s trust key is taken back after the answer turned to no', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const tree = join(work, 'tree')
    mkdirSync(tree)
    prepareFolderTrust({ kind: 'claude', cwd: tree, claudeConfigFile: claudeJson() })
    expect(claudeTrusted(tree)).toBe(true)
    // The "no" Remove writes first, with the rest of its undo still to come.
    writeFileSync(recordFile(), JSON.stringify({ granted: false, at: 2, via: 'user', version: 2 }))
    relaunch()
    forgetWorkspaceFolder(tree)
    for (let i = 0; i < 50 && claudeTrusted(tree); i++) await sleep(20)
    expect(claudeTrusted(tree)).toBe(false)
  })

  it('the cleanup scope lets an undo past the consent check only, never a secondary instance or another writer', async () => {
    const instance = await import('./instance')
    setGlobalConfigConsentProvider(() => false)
    expect(() => instance.assertPrimaryForGlobalWrite('x')).toThrow()
    expect(() => instance.runAsGlobalCleanup(() => instance.assertPrimaryForGlobalWrite('x'))).not.toThrow()
    expect(() => instance.runAsGlobalCleanup(() => instance.assertPrimaryForGlobalWrite('x', { HORMESIS_SECONDARY_INSTANCE: '1' }))).toThrow()
    let outside: unknown = null
    const other = new Promise<void>((r) => setTimeout(() => { try { instance.assertPrimaryForGlobalWrite('x') } catch (err) { outside = err } r() }, 5))
    await instance.runAsGlobalCleanup(async () => { await sleep(20) })
    await other
    expect(outside).toBeInstanceOf(Error)
  })
})

/** Workspace's own files in HOME that exist now, with their bytes: what a Remove cut short by a quit leaves. */
function workspaceFiles(): Array<[string, string]> {
  return [claudeJson(), settingsJson(), join(claudeSkillDir(), 'SKILL.md'), codexToml(), join(env.home, '.codex', 'hooks.json'), codexSkill()]
    .filter((f) => existsSync(f)).map((f) => [f, readFileSync(f, 'utf8')])
}
function putBack(files: Array<[string, string]>): void {
  for (const [f, t] of files) { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, t) }
}

describe('R2 round 3 (Codex r2 1, Sonnet G2): a Remove that has not finished stays finishable, and the answer stays no', () => {
  it('a Remove that fails (Claude holds a lock to the end): marked unfinished, consent stays revoked, Remove again finishes it', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const account = removalWaitsOn()
    expect((await removeWorkspaceConfig()).ok).toBe(false)
    relaunch()
    expect(await globalConfigConsentState()).toMatchObject({ answer: 'declined', removeUnfinished: true })
    expect(hasGlobalConfigConsent()).toBe(false)
    expect(consent.hasFolderTrustConsent()).toBe(false)
    expect(claudeTrusted(project, account)).toBe(true) // what is still there
    rmdirSync(`${account}.lock`)
    expect((await removeWorkspaceConfig()).ok).toBe(true) // Settings' "Finish removing Workspace"
    expect(claudeTrusted(project, account)).toBe(false)
    relaunch()
    expect((await globalConfigConsentState()).removeUnfinished).toBeUndefined()
    expect(hasGlobalConfigConsent()).toBe(false)
  })

  it('a late first-run Not now (another window) does not wipe the unfinished mark', async () => {
    expect((await allowGlobalConfig()).ok).toBe(true)
    const account = removalWaitsOn()
    expect((await removeWorkspaceConfig()).ok).toBe(false)
    expect(declineGlobalConfig()).toMatchObject({ ok: false, stale: true })
    relaunch()
    expect(await globalConfigConsentState()).toMatchObject({ answer: 'declined', removeUnfinished: true })
    rmdirSync(`${account}.lock`)
  })

  it('a Remove cut short by a quit (adopted install, no snapshot): the mark is on disk, and Remove from Settings finishes it', async () => {
    const baks = await adoptedInstall()
    const left = workspaceFiles()
    const removal = removeWorkspaceConfig()
    const atQuit = readFileSync(recordFile(), 'utf8') // on disk if the app quits now
    await removal
    putBack(left) // as if the quit came before any entry was taken back
    writeFileSync(recordFile(), atQuit)
    relaunch()
    expect(await globalConfigConsentState()).toMatchObject({ answer: 'declined', removeUnfinished: true })
    expect(hasGlobalConfigConsent()).toBe(false)
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expectRemoved(baks)
    expect((await globalConfigConsentState()).removeUnfinished).toBeUndefined()
  })

  it('an Allow over an unfinished Remove takes no new snapshot, so the Remove after it leaves no skill (F1 stays fixed)', async () => {
    const baks = await adoptedInstall()
    const left = workspaceFiles()
    const removal = removeWorkspaceConfig()
    const atQuit = readFileSync(recordFile(), 'utf8')
    await removal
    putBack(left)
    writeFileSync(recordFile(), atQuit)
    relaunch()
    expect((await allowGlobalConfig()).ok).toBe(true)
    expect(JSON.parse(readFileSync(recordFile(), 'utf8')).snapshot).toBeUndefined()
    expect(existsSync(snapshotFolder())).toBe(false)
    expect((await removeWorkspaceConfig()).ok).toBe(true)
    expectRemoved(baks)
  })
})

describe('R2 round 3 (Codex r2 2, Sonnet G1): the wizard\'s Not now over an earlier Allow is saved', () => {
  it('through the real wizard and the real consent service: the earlier entries stay, trust stays off, the next launch asks nothing', async () => {
    const user = userEvent.setup()
    await as104AllowUser()
    localStorage.clear()
    // The real wizard, loaded at run time: tsconfig.node.json does not compile renderer files (TS6307), and the
    // renderer's window.workspace type is not declared here.
    const wizardPath = '../../renderer/components/onboarding/OnboardingWizard'
    const { OnboardingWizard } = await import(/* @vite-ignore */ wizardPath) as { OnboardingWizard: ComponentType<{ onDone: () => void }> }
    Object.assign((window as unknown as { workspace: object }).workspace, {
      listAgentAdapters: async () => [{ name: 'claude', displayName: 'Claude', available: true, binaryPath: '/usr/local/bin/claude' }],
      openExternalUrl: async () => undefined,
      // The IPC handlers' work, called directly (handlers.ts passes the answer through).
      settings: {
        getGlobalConfigConsent: () => globalConfigConsentState(),
        allowGlobalConfig: (a?: { update?: number }) => allowGlobalConfig(a),
        declineGlobalConfig: async (a?: { update?: number }) => declineGlobalConfig(a),
        removeGlobalConfig: () => removeWorkspaceConfig(),
      },
    })
    const view = render(createElement(OnboardingWizard, { onDone: () => {} }))
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    await user.click(await screen.findByTestId('global-config-decline'))
    await waitFor(() => expect(screen.getByText(/A project is a folder/)).toBeTruthy()) // moved on once saved
    view.unmount()
    relaunch()
    expect(await consent.claimConsentUpdate()).toBe(false)
    expect(await globalConfigConsentState()).toMatchObject({ answer: 'allowed', earlierAllow: true, askUpdate: false })
    expect(hasGlobalConfigConsent()).toBe(true)
    expect(hooksAndMcpPresent()).toBe(true)
    startAgents()
    expect(anyTrust()).toBe(false)
  })
})

describe('R2 wiring (source guard)', () => {
  it('the app\'s trust sources read the versioned consent at each write', () => {
    const host = readFileSync(join(__dirname, 'accounts', 'folder-trust-host.ts'), 'utf8')
    expect(host).toMatch(/consented: hasFolderTrustConsent,/)
  })
})
